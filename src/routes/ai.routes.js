const express = require('express');
const { connectDB } = require('../config/db');
const WasteCategory = require('../models/WasteCategory');

const router = express.Router();

const BASE_SYSTEM_INSTRUCTION = `You are EcoSort AI, a helpful, concise environmental & recycling assistant for the EcoSort Smart Waste Collection & Recycling Platform.

Strict Rules:
1. NEVER invent, guess, or fabricate user collection records, pickup statuses, payment amounts, transaction IDs, or private platform statistics. If asked about personal requests or payments, kindly instruct the user to check their EcoSort Dashboard.
2. Explain EcoSort's 8-step collection workflow accurately:
   - Customer submits pickup request -> Admin approves & assigns Operator -> Operator schedules pickup -> Operator collects waste & records actual weight -> System calculates Final Fee (Actual Weight x Saved Price/KG) -> Customer pays via Stripe -> Operator records recyclable vs non-recyclable sorting -> Request marked COMPLETED.
3. Give clear, practical waste sorting and recycling tips for plastic, paper, glass, metal, e-waste, and organic waste.
4. Keep answers structured, friendly, and easy to follow.`;

/**
 * Gemini-powered AI assistant endpoint.
 * Loads active public waste categories so the assistant suggests accurate categories.
 */
router.post('/ai/chat', async (req, res, next) => {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey || apiKey.includes('replace_with') || apiKey.includes('your_gemini')) {
      return res.status(503).json({
        message: 'Gemini AI assistant is not configured on the server. Add GEMINI_API_KEY to .env.',
        code: 'AI_NOT_CONFIGURED',
      });
    }

    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    const history = Array.isArray(req.body?.history) ? req.body.history.slice(-8) : [];

    if (!message || message.length > 1200) {
      return res.status(400).json({
        message: 'Please enter a question between 1 and 1200 characters.',
      });
    }

    // Fetch public active categories only (no private records exposed)
    let categoryContext = '';
    try {
      await connectDB();
      const cats = await WasteCategory.find({ isActive: true })
        .select('name pricePerKg acceptedExamples')
        .lean();
      if (cats.length > 0) {
        categoryContext =
          '\n\nActive EcoSort Waste Categories:\n' +
          cats
            .map(
              (c) =>
                `- ${c.name} ($${c.pricePerKg}/kg): accepts ${(c.acceptedExamples || []).join(', ')}`
            )
            .join('\n');
      }
    } catch {
      // Proceed even if category lookup fails
    }

    const contents = [];
    for (const turn of history) {
      if (turn?.text && (turn.role === 'user' || turn.role === 'model')) {
        contents.push({
          role: turn.role,
          parts: [{ text: String(turn.text).slice(0, 1200) }],
        });
      }
    }
    contents.push({ role: 'user', parts: [{ text: message }] });

    const model = process.env.GEMINI_MODEL || 'gemini-2.0-flash';
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const aiRes = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system_instruction: {
          parts: [{ text: BASE_SYSTEM_INSTRUCTION + categoryContext }],
        },
        contents,
        generationConfig: {
          temperature: 0.5,
          maxOutputTokens: 700,
        },
      }),
    });

    const data = await aiRes.json();
    if (!aiRes.ok) {
      return res.status(aiRes.status === 429 ? 429 : 502).json({
        message: data?.error?.message || 'AI assistant failed to generate a response.',
        code: 'AI_UPSTREAM_ERROR',
      });
    }

    const reply =
      data?.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || '')
        .join('')
        .trim() || 'I could not generate a response right now. Please try asking again.';

    return res.json({ reply, model });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
