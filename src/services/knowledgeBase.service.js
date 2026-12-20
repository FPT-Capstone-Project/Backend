const diseaseModel = require('../models/diseaseManagement.model');
const knowledgeModel = require('../models/knowledgeBase.model');
const AppError = require('../utils/app-error');

const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH'];
const APPROVAL_STATUSES = ['PENDING_REVIEW', 'APPROVED', 'REJECTED'];
const PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

function parseId(value, field) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new AppError(`${field} must be a positive integer`, 400);
  }
  return parsed;
}

function parseText(value, field, { required = false, maxLength = 5000 } = {}) {
  if (value === undefined) {
    if (required) throw new AppError(`${field} is required`, 400);
    return undefined;
  }
  if (value === null) {
    if (required) throw new AppError(`${field} is required`, 400);
    return null;
  }
  if (typeof value !== 'string') throw new AppError(`${field} must be a string`, 400);
  const text = value.trim();
  if (required && !text) throw new AppError(`${field} is required`, 400);
  if (text.length > maxLength) throw new AppError(`${field} must be at most ${maxLength} characters`, 400);
  return text || null;
}

function parseNullableText(value, field, maxLength = 5000) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return parseText(value, field, { maxLength });
}

function parseEnum(value, field, allowed) {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = parseText(value, field, { required: true, maxLength: 50 }).toUpperCase();
  if (!allowed.includes(parsed)) {
    throw new AppError(`${field} must be one of: ${allowed.join(', ')}`, 400);
  }
  return parsed;
}

function parseNullableEnum(value, field, allowed) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return parseEnum(value, field, allowed);
}

function parseKeywords(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new AppError('keywords must be an array of strings', 400);
  const keywords = [];
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== 'string') throw new AppError('keywords must be an array of strings', 400);
    const keyword = item.trim();
    if (!keyword) continue;
    if (keyword.length > 100) throw new AppError('keywords must be at most 100 characters each', 400);
    const normalized = keyword.toLowerCase();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      keywords.push(keyword);
    }
  }
  return keywords;
}

function parsePage(query = {}) {
  const page = query.page === undefined ? 1 : Number(query.page);
  const pageSize = query.pageSize === undefined ? PAGE_SIZE : Number(query.pageSize);
  if (!Number.isInteger(page) || page < 1) throw new AppError('page must be a positive integer', 400);
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    throw new AppError(`pageSize must be between 1 and ${MAX_PAGE_SIZE}`, 400);
  }
  return { page, pageSize, limit: pageSize, offset: (page - 1) * pageSize };
}

function parseBoolean(value, field) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  if (String(value).toLowerCase() === 'true') return true;
  if (String(value).toLowerCase() === 'false') return false;
  throw new AppError(`${field} must be true or false`, 400);
}

function readField(payload, camelName, snakeName) {
  return payload[camelName] !== undefined ? payload[camelName] : payload[snakeName];
}

function assertPayload(payload, allowedFields) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AppError('Request body must be an object', 400);
  }
  const unsupported = Object.keys(payload).filter((key) => !allowedFields.has(key));
  if (unsupported.length) throw new AppError(`Unsupported fields: ${unsupported.join(', ')}`, 400);
}

async function getActor(user) {
  const userId = parseId(user?.user_id, 'userId');
  const roleName = await diseaseModel.getRole(userId);
  if (!roleName) throw new AppError('User role not found or account is inactive', 403);
  return { userId, roleId: Number(user.role_id), roleName };
}

function requireExpert(actor) {
  if (actor.roleId !== 1 && !diseaseModel.isExpertRole(actor.roleName)) {
    throw new AppError('Mushroom Expert role is required', 403);
  }
}

function requireAdmin(actor) {
  if (actor.roleId !== 1) throw new AppError('Admin role is required', 403);
}

function parseKnowledgeData(payload, { create = false } = {}) {
  const allowed = new Set([
    'issueType', 'issue_type',
    'problemTitle', 'problem_title',
    'problemDescription', 'problem_description',
    'keywords',
    'diagnosis',
    'solution',
    'severity',
  ]);
  assertPayload(payload, allowed);
  if (!create && Object.keys(payload).length === 0) {
    throw new AppError('No update data provided', 400);
  }

  const issueTypeValue = readField(payload, 'issueType', 'issue_type');
  const problemTitleValue = readField(payload, 'problemTitle', 'problem_title');
  const problemDescriptionValue = readField(payload, 'problemDescription', 'problem_description');
  const data = {};
  if (issueTypeValue !== undefined) {
    data.issueType = parseText(issueTypeValue, 'issueType', {
      required: true,
      maxLength: 100,
    }).toUpperCase();
  }
  if (problemTitleValue !== undefined) {
    data.problemTitle = parseText(problemTitleValue, 'problemTitle', {
      required: true,
      maxLength: 255,
    });
  }
  if (problemDescriptionValue !== undefined) {
    data.problemDescription = parseNullableText(
      problemDescriptionValue,
      'problemDescription',
    );
  }
  if (payload.keywords !== undefined) data.keywords = parseKeywords(payload.keywords);
  if (payload.diagnosis !== undefined) data.diagnosis = parseNullableText(payload.diagnosis, 'diagnosis');
  if (payload.solution !== undefined) {
    data.solution = parseText(payload.solution, 'solution', { required: true });
  }
  if (payload.severity !== undefined) {
    data.severity = parseNullableEnum(payload.severity, 'severity', SEVERITIES);
  }

  if (create) {
    if (data.issueType === undefined) throw new AppError('issueType is required', 400);
    if (data.problemTitle === undefined) throw new AppError('problemTitle is required', 400);
    if (data.solution === undefined) throw new AppError('solution is required', 400);
    data.keywords = data.keywords ?? [];
  }
  return data;
}

async function create(user, payload = {}) {
  const actor = await getActor(user);
  requireExpert(actor);
  const data = parseKnowledgeData(payload, { create: true });
  return knowledgeModel.create({
    ...data,
    createdBy: actor.userId,
    approvedBy: actor.userId,
  });
}

async function list(user, query = {}) {
  const actor = await getActor(user);
  requireExpert(actor);
  const pagination = parsePage(query);
  const issueType = query.issueType ?? query.issue_type;
  const approvalStatus = query.approvalStatus ?? query.approval_status;
  const parsedIssueType = issueType === undefined || issueType === null || issueType === ''
    ? undefined
    : parseText(issueType, 'issueType', { maxLength: 100 }).toUpperCase();
  const queryText = parseText(query.query ?? query.search, 'query', { maxLength: 500 });
  const filters = {
    issueType: parsedIssueType,
    approvalStatus: parseEnum(approvalStatus, 'approvalStatus', APPROVAL_STATUSES),
    isActive: parseBoolean(query.isActive ?? query.is_active, 'isActive'),
    query: queryText || undefined,
    limit: pagination.limit,
    offset: pagination.offset,
  };
  const result = await knowledgeModel.findAll(filters);
  return {
    records: result.records,
    pagination: {
      page: pagination.page,
      pageSize: pagination.pageSize,
      total: result.total,
      totalPages: Math.ceil(result.total / pagination.pageSize),
    },
  };
}

async function getById(user, value) {
  const actor = await getActor(user);
  requireExpert(actor);
  const record = await knowledgeModel.findById(parseId(value, 'knowledgeId'));
  if (!record) throw new AppError('Knowledge not found', 404);
  return record;
}

async function update(user, value, payload = {}) {
  const actor = await getActor(user);
  requireExpert(actor);
  const data = parseKnowledgeData(payload);
  const updated = await knowledgeModel.updateById(
    parseId(value, 'knowledgeId'),
    data,
    actor.userId,
  );
  if (!updated) throw new AppError('Knowledge not found', 404);
  return updated;
}

async function approve(user, value) {
  const actor = await getActor(user);
  requireAdmin(actor);
  const approved = await knowledgeModel.approveById(parseId(value, 'knowledgeId'), actor.userId);
  if (!approved) throw new AppError('Knowledge not found', 404);
  return approved;
}

async function deactivate(user, value) {
  const actor = await getActor(user);
  requireAdmin(actor);
  const deactivated = await knowledgeModel.deactivateById(parseId(value, 'knowledgeId'));
  if (!deactivated) throw new AppError('Knowledge not found', 404);
  return deactivated;
}

async function search(user, payload = {}) {
  const actor = await getActor(user);
  requireExpert(actor);
  assertPayload(payload, new Set([
    'query', 'search',
    'issueType', 'issue_type',
    'approvalStatus', 'approval_status',
    'isActive', 'is_active',
    'limit',
  ]));
  const issueType = payload.issueType ?? payload.issue_type;
  const approvalStatus = payload.approvalStatus ?? payload.approval_status;
  const parsedIssueType = issueType === undefined || issueType === null || issueType === ''
    ? undefined
    : parseText(issueType, 'issueType', { maxLength: 100 }).toUpperCase();
  const queryText = parseText(payload.query ?? payload.search, 'query', { maxLength: 500 });
  const limit = payload.limit === undefined ? 20 : Number(payload.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    throw new AppError(`limit must be between 1 and ${MAX_PAGE_SIZE}`, 400);
  }
  const result = await knowledgeModel.findAll({
    issueType: parsedIssueType,
    approvalStatus: parseEnum(approvalStatus, 'approvalStatus', APPROVAL_STATUSES),
    isActive: parseBoolean(payload.isActive ?? payload.is_active, 'isActive'),
    query: queryText || undefined,
    limit,
    offset: 0,
  });
  return result.records;
}

async function matchIssue(user, issueId) {
  const actor = await getActor(user);
  requireExpert(actor);
  const issue = await diseaseModel.findIssue(parseId(issueId, 'issueId'));
  if (!issue) throw new AppError('Issue not found', 404);
  return knowledgeModel.findMatches(issue);
}

async function matchProblem(user, payload = {}) {
  const actor = await getActor(user);
  requireExpert(actor);
  assertPayload(payload, new Set([
    'problemText', 'problem_text',
    'query', 'search', 'question',
    'issueType', 'issue_type',
    'problemTitle', 'problem_title', 'title',
    'problemDescription', 'problem_description', 'description',
    'limit',
  ]));

  const problemText = parseText(
    payload.problemText ?? payload.problem_text ?? payload.query ?? payload.search ?? payload.question,
    'problemText',
    { maxLength: 5000 },
  );
  const issueType = payload.issueType ?? payload.issue_type;
  const problemTitle = payload.problemTitle ?? payload.problem_title ?? payload.title;
  const problemDescription = payload.problemDescription ?? payload.problem_description ?? payload.description;
  const parsedIssueType = issueType === undefined || issueType === null || issueType === ''
    ? undefined
    : parseText(issueType, 'issueType', { maxLength: 100 }).toUpperCase();
  const parsedProblemTitle = problemTitle === undefined
    ? undefined
    : parseText(problemTitle, 'problemTitle', { maxLength: 255 });
  const parsedProblemDescription = problemDescription === undefined
    ? undefined
    : parseText(problemDescription, 'problemDescription', { maxLength: 5000 });
  const limit = payload.limit === undefined ? 10 : Number(payload.limit);

  if (!problemText && !parsedProblemTitle && !parsedProblemDescription) {
    throw new AppError('problemText or problemTitle or problemDescription is required', 400);
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) {
    throw new AppError('limit must be between 1 and 10', 400);
  }

  const text = problemText || parsedProblemTitle || parsedProblemDescription;
  return knowledgeModel.findMatches({
    issue_type: parsedIssueType,
    title: parsedProblemTitle || text,
    description: parsedProblemDescription || text,
    question: problemText || undefined,
  }, { limit });
}

module.exports = {
  create,
  list,
  getById,
  update,
  approve,
  deactivate,
  search,
  matchIssue,
  matchProblem,
};
