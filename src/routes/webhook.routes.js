const express = require('express');
const { receiveGhnWebhook } = require('../controllers/ghnWebhook.controller');

const router = express.Router();

router.post('/ghn', receiveGhnWebhook);

module.exports = router;
