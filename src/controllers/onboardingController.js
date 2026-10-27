/** Public restaurant signup: GET /signup (form), POST /api/onboarding (submit). */
const express = require('express');
const router = express.Router();
const onboardingService = require('../services/onboardingService');

const PAGE = require('./onboardingPage');

router.get('/signup', (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
  res.status(200).type('html').send(PAGE);
});

router.post('/api/onboarding', async (req, res) => {
  try {
    const ip = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.ip || '';
    const r = await onboardingService.submit(req.body, String(ip).split(',')[0].trim());
    if (!r.ok) return res.status(r.status).json({ success: false, error: r.error });
    res.status(201).json({ success: true, code: r.code, joinUrl: r.joinUrl, items: r.items });
  } catch (e) {
    console.error('Onboarding error:', e);
    res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
  }
});

module.exports = router;
