const knowledgeService = require('../services/knowledgeBase.service');

async function create(req, res) {
  const knowledge = await knowledgeService.create(req.user, req.body || {});
  res.status(201).json({ message: 'Knowledge created successfully', data: knowledge });
}

async function list(req, res) {
  const result = await knowledgeService.list(req.user, req.query || {});
  res.json({ data: result.records, pagination: result.pagination });
}

async function getById(req, res) {
  const knowledge = await knowledgeService.getById(req.user, req.params.id);
  res.json({ data: knowledge });
}

async function update(req, res) {
  const knowledge = await knowledgeService.update(req.user, req.params.id, req.body || {});
  res.json({ message: 'Knowledge updated successfully', data: knowledge });
}

async function approve(req, res) {
  const knowledge = await knowledgeService.approve(req.user, req.params.id);
  res.json({ message: 'Knowledge approved successfully', data: knowledge });
}

async function deactivate(req, res) {
  const knowledge = await knowledgeService.deactivate(req.user, req.params.id);
  res.json({ message: 'Knowledge deactivated successfully', data: knowledge });
}

async function search(req, res) {
  const records = await knowledgeService.search(req.user, req.body || {});
  res.json({ data: records });
}

async function matchIssue(req, res) {
  const records = await knowledgeService.matchIssue(req.user, req.params.issueId);
  res.json({ data: records });
}

async function matchProblem(req, res) {
  const records = await knowledgeService.matchProblem(req.user, req.body || {});
  res.json({ data: records });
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
