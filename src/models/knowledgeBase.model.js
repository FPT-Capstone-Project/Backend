const pool = require('../config/db');

function normalizeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function textTokens(value) {
  return new Set(normalizeText(value).split(' ').filter(Boolean));
}

function textSimilarity(left, right) {
  const normalizedLeft = normalizeText(left);
  const normalizedRight = normalizeText(right);
  if (!normalizedLeft || !normalizedRight) return 0;
  if (normalizedLeft === normalizedRight) return 1;
  if (normalizedLeft.includes(normalizedRight) || normalizedRight.includes(normalizedLeft)) return 0.85;

  const leftTokens = textTokens(normalizedLeft);
  const rightTokens = textTokens(normalizedRight);
  const intersection = [...leftTokens].filter((token) => rightTokens.has(token)).length;
  const union = new Set([...leftTokens, ...rightTokens]).size;
  return union ? intersection / union : 0;
}

function keywordSimilarity(issueText, keywords) {
  const issueTokens = textTokens(issueText);
  const keywordTokens = new Set(
    (Array.isArray(keywords) ? keywords : [])
      .flatMap((keyword) => [...textTokens(keyword)]),
  );
  if (!issueTokens.size || !keywordTokens.size) return 0;
  return [...issueTokens].filter((token) => keywordTokens.has(token)).length / keywordTokens.size;
}

function hasKeywordMatch(issueText, keywords) {
  const normalizedIssueText = normalizeText(issueText);
  if (!normalizedIssueText) return false;
  return (Array.isArray(keywords) ? keywords : []).some((keyword) => {
    const normalizedKeyword = normalizeText(keyword);
    return normalizedKeyword !== '' && normalizedIssueText.includes(normalizedKeyword);
  });
}

function matchScore(issue, knowledge) {
  const problemText = [
    issue.title,
    issue.description,
    issue.question,
  ].filter(Boolean).join(' ');
  const issueText = [
    issue.issue_type,
    issue.title,
    issue.description,
    issue.question,
  ].filter(Boolean).join(' ');
  const knowledgeText = [
    knowledge.issue_type,
    knowledge.problem_title,
    knowledge.problem_description,
    ...(knowledge.keywords || []),
  ].filter(Boolean).join(' ');

  const score = (
    textSimilarity(issue.issue_type, knowledge.issue_type) * 0.25
    + textSimilarity(issue.title, knowledge.problem_title) * 0.35
    + textSimilarity(issue.description, knowledge.problem_description) * 0.20
    + textSimilarity(issueText, knowledgeText) * 0.10
    + keywordSimilarity(issueText, knowledge.keywords) * 0.10
  );
  const exactTitleMatch = normalizeText(issue.title) === normalizeText(knowledge.problem_title)
    && normalizeText(issue.title) !== '';
  const exactKeywordMatch = hasKeywordMatch(problemText, knowledge.keywords);
  return exactTitleMatch || exactKeywordMatch ? Math.max(score, 0.45) : score;
}

async function findApprovedActive(client = pool) {
  const result = await client.query(
    `SELECT knowledge_id, issue_type, problem_title, problem_description,
            keywords, diagnosis, solution, severity, approval_status,
            is_active, created_by, approved_by, approved_at, created_at, updated_at
     FROM public.cultivation_knowledge_base
     WHERE approval_status = 'APPROVED' AND is_active = TRUE`,
  );
  return result.rows;
}

async function findMatches(issue, { limit = 10, client = pool } = {}) {
  const records = await findApprovedActive(client);
  return records
    .map((knowledge) => ({
      ...knowledge,
      match_score: Number(matchScore(issue, knowledge).toFixed(4)),
    }))
    .filter((knowledge) => knowledge.match_score >= 0.45)
    .sort((left, right) => right.match_score - left.match_score)
    .slice(0, limit);
}

async function findUnambiguousMatch(issue, client) {
  const [best, next] = await findMatches(issue, { limit: 2, client });
  return best && best.match_score !== next?.match_score ? best : null;
}

// Keep the original next action alongside the saved lookup on databases with the original schema.
const ISSUE_GUIDANCE_PREFIX = 'MCMS_ISSUE_GUIDANCE_V1:';

function encodeIssueGuidance(issue) {
  return ISSUE_GUIDANCE_PREFIX + JSON.stringify({
    nextAction: issue.next_action ?? null,
    checkedAt: issue.knowledge_checked_at,
    guidance: issue.knowledge_guidance ?? null,
    result: issue.knowledge_result ?? null,
  });
}

function publicIssue(row) {
  if (!row?.next_action?.startsWith(ISSUE_GUIDANCE_PREFIX)) return row;
  let saved;
  try {
    saved = JSON.parse(row.next_action.slice(ISSUE_GUIDANCE_PREFIX.length));
  } catch {
    return row;
  }
  if (!saved || typeof saved.checkedAt !== 'string' || !Object.hasOwn(saved, 'nextAction')) return row;
  return { ...row, next_action: saved.nextAction, knowledge_checked_at: saved.checkedAt,
    knowledge_guidance: saved.guidance, knowledge_result: saved.result };
}

// The caller owns the transaction and the newly inserted or locked issue row.
async function applyKnowledgeGuidance(client, issue) {
  const best = await findUnambiguousMatch(issue, client);
  const guidance = best ? {
    knowledge_id: best.knowledge_id,
    problem_title: best.problem_title,
    diagnosis: best.diagnosis,
    solution: best.solution,
  } : null;
  const result = await client.query(
    `UPDATE cultivation_issues SET next_action = $2,
       status = CASE WHEN $3 THEN 'IN_PROGRESS' ELSE status END
     WHERE issue_id = $1 RETURNING *`,
    [issue.issue_id, encodeIssueGuidance({ ...issue, knowledge_checked_at: new Date().toISOString(),
      knowledge_guidance: guidance }), Boolean(guidance)],
  );
  return publicIssue(result.rows[0]);
}

async function findBestMatch(issue, client = pool) {
  const matches = await findMatches(issue, { limit: 1, client });
  return matches[0] || null;
}

async function findAll({ issueType, approvalStatus, isActive, query, limit, offset } = {}) {
  const filters = [];
  const values = [];
  if (issueType !== undefined) {
    values.push(issueType);
    filters.push(`issue_type = $${values.length}`);
  }
  if (approvalStatus !== undefined) {
    values.push(approvalStatus);
    filters.push(`approval_status = $${values.length}`);
  }
  if (isActive !== undefined) {
    values.push(isActive);
    filters.push(`is_active = $${values.length}`);
  }
  if (query !== undefined) {
    values.push(`%${query}%`);
    const placeholder = `$${values.length}`;
    filters.push(`(
      issue_type ILIKE ${placeholder}
      OR problem_title ILIKE ${placeholder}
      OR COALESCE(problem_description, '') ILIKE ${placeholder}
      OR COALESCE(diagnosis, '') ILIKE ${placeholder}
      OR solution ILIKE ${placeholder}
      OR COALESCE(array_to_string(keywords, ' '), '') ILIKE ${placeholder}
    )`);
  }

  const countResult = await pool.query(
    `SELECT COUNT(*)::int AS total
     FROM public.cultivation_knowledge_base
     ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}`,
    values,
  );
  values.push(limit, offset);
  const result = await pool.query(
    `SELECT knowledge_id, issue_type, problem_title, problem_description,
            keywords, diagnosis, solution, severity, approval_status,
            is_active, created_by, approved_by, approved_at, created_at, updated_at
     FROM public.cultivation_knowledge_base
     ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
     ORDER BY updated_at DESC, knowledge_id DESC
     LIMIT $${values.length - 1} OFFSET $${values.length}`,
    values,
  );
  return { records: result.rows, total: Number(countResult.rows[0]?.total || 0) };
}

async function findById(id) {
  const result = await pool.query(
    `SELECT knowledge_id, issue_type, problem_title, problem_description,
            keywords, diagnosis, solution, severity, approval_status,
            is_active, created_by, approved_by, approved_at, created_at, updated_at
     FROM public.cultivation_knowledge_base
     WHERE knowledge_id = $1`,
    [id],
  );
  return result.rows[0] || null;
}

async function create(data) {
  const result = await pool.query(
    `INSERT INTO public.cultivation_knowledge_base (
       issue_type, problem_title, problem_description, keywords,
       diagnosis, solution, severity, created_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [
      data.issueType,
      data.problemTitle,
      data.problemDescription ?? null,
      data.keywords,
      data.diagnosis ?? null,
      data.solution,
      data.severity ?? null,
      data.createdBy,
    ],
  );
  return result.rows[0];
}

async function updateById(id, data) {
  const fields = [];
  const values = [];
  const columns = {
    issueType: 'issue_type',
    problemTitle: 'problem_title',
    problemDescription: 'problem_description',
    keywords: 'keywords',
    diagnosis: 'diagnosis',
    solution: 'solution',
    severity: 'severity',
  };
  for (const [key, column] of Object.entries(columns)) {
    if (data[key] === undefined) continue;
    values.push(data[key]);
    fields.push(`${column} = $${values.length}`);
  }
  values.push(id);
  const result = await pool.query(
    `UPDATE public.cultivation_knowledge_base
     SET ${fields.join(', ')},
         approval_status = 'PENDING_REVIEW',
         approved_by = NULL,
         approved_at = NULL,
         updated_at = NOW()
     WHERE knowledge_id = $${values.length}
     RETURNING *`,
    values,
  );
  return result.rows[0] || null;
}

async function approveById(id, approvedBy) {
  const result = await pool.query(
    `UPDATE public.cultivation_knowledge_base
     SET approval_status = 'APPROVED',
         approved_by = $2,
         approved_at = NOW(),
         updated_at = NOW()
     WHERE knowledge_id = $1
     RETURNING *`,
    [id, approvedBy],
  );
  return result.rows[0] || null;
}

async function deactivateById(id) {
  const result = await pool.query(
    `UPDATE public.cultivation_knowledge_base
     SET is_active = FALSE, updated_at = NOW()
     WHERE knowledge_id = $1
     RETURNING *`,
    [id],
  );
  return result.rows[0] || null;
}

module.exports = {
  findAll,
  findById,
  create,
  updateById,
  approveById,
  deactivateById,
  publicIssue,
  encodeIssueGuidance,
  applyKnowledgeGuidance,
  findUnambiguousMatch,
  findMatches,
  findBestMatch,
};
