const path = require('path');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const Anthropic = require('@anthropic-ai/sdk');

const PORT = process.env.PORT || 3000;
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://saqogelaxxqharfiabsw.supabase.co';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const ADMIN_KEY = process.env.ADMIN_KEY;
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;

const supabase = SERVICE_ROLE_KEY
  ? createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } })
  : null;
const anthropic = ANTHROPIC_API_KEY ? new Anthropic({ apiKey: ANTHROPIC_API_KEY }) : null;

const CATEGORIES = ['relationship', 'money_scam', 'family', 'workplace', 'campus'];
const TONES = ['funny', 'dramatic', 'shocking', 'wholesome'];

const GENERATION_SYSTEM_PROMPT = `You write anonymous, fictional "gist" cards for GistMe, a Nigerian-style gossip/drama social feed. Every card is pure fiction: no real person, company, or specific real event should ever be recognizable in it, even though it should read exactly like real overheard gist -- specific, textured, a little unhinged, full of Nigerian English/Pidgin flavor where it fits naturally ("dey", "sha", "abeg", "wahala", "babe", etc., used the way a real person would text it, not forced into every sentence).

Each card has two SEPARATE pieces of text:
- "hook": a short, punchy teaser (roughly 1 sentence, under 140 characters) shown first, meant to make someone stop scrolling and swipe to read more. It should NOT just be the first sentence of the gist -- it's a distinct, more dramatic/intriguing framing of what's coming.
- "text": the full gist itself, 3-8 sentences, telling the actual story with specific (but entirely invented) details -- the kind of thing that makes gist feel real: a day-by-day escalation, a specific overheard quote, a petty detail.

Valid categories: ${CATEGORIES.join(', ')}.
Valid tones: ${TONES.join(', ')}.

Respond with ONLY a JSON array, no other text, no markdown code fences. Each element: {"hook": "...", "text": "...", "category": "one of the valid categories", "tone_tags": ["one or two of the valid tones"]}.`;

const SAFETY_SYSTEM_PROMPT = `You are a content safety classifier for an anonymous, fiction-only gossip app. You will be shown one gist card (a hook and a full text). Flag it if it reads as being about a specific real, identifiable person, company, or real documented event (real names, real specific organizations, a real news story), or if it contains genuinely harmful content: doxxing-level specificity, slurs, graphic sexual or violent content, or content that targets a real private individual. Ordinary fictional drama, petty pettiness, or dark comedy is fine and should pass -- only flag actual real-world identifiability or genuine harm.

Respond with exactly one line: either "PASS" or "FLAG: <short reason>".`;

async function generateGistBatch(count) {
  const msg = await anthropic.messages.create({
    model: 'claude-sonnet-5-6',
    max_tokens: 4096,
    system: GENERATION_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: `Generate ${count} gist cards now, as a JSON array. Spread them across different categories and tones -- don't make them all the same category.` }],
  });
  const text = msg.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
  const match = text.match(/\[[\s\S]*\]/);
  if (!match) throw new Error('model did not return a JSON array');
  return JSON.parse(match[0]);
}

async function safetyCheck(card) {
  const msg = await anthropic.messages.create({
    model: 'claude-haiku-5-5',
    max_tokens: 200,
    system: SAFETY_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: `HOOK: ${card.hook}\n\nGIST: ${card.text}` }],
  });
  const text = msg.content.map((block) => (block.type === 'text' ? block.text : '')).join('').trim();
  return { passed: /^PASS/i.test(text), reason: text };
}

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Pinged by Render's own health check and by UptimeRobot to keep the
// free-tier instance from spinning down.
app.get('/health', (req, res) => res.status(200).send('ok'));

app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

app.post('/api/gists', async (req, res) => {
  if (!ADMIN_KEY || !supabase) {
    return res.status(503).json({ error: 'server is missing ADMIN_KEY or SUPABASE_SERVICE_ROLE_KEY' });
  }
  if (req.get('x-admin-key') !== ADMIN_KEY) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  const { text, hook, category, tone_tags, status } = req.body || {};
  if (!text || !String(text).trim() || !hook || !String(hook).trim() || !category || !String(category).trim()) {
    return res.status(400).json({ error: 'hook, text and category are required' });
  }

  const { data, error } = await supabase
    .from('gist_cards')
    .insert({
      text: String(text).trim(),
      hook: String(hook).trim(),
      category: String(category).trim(),
      tone_tags: Array.isArray(tone_tags) ? tone_tags.filter(Boolean) : [],
      status: status === 'pending' ? 'pending' : 'live',
    })
    .select()
    .single();

  if (error) return res.status(500).json({ error: error.message });
  res.status(201).json(data);
});

// Generates a batch of gist cards with an LLM, runs each through a
// separate safety-classifier pass, and inserts only the ones that pass.
// Flagged/malformed cards are reported back, never inserted.
app.post('/api/generate', async (req, res) => {
  if (!ADMIN_KEY || !supabase) {
    return res.status(503).json({ error: 'server is missing ADMIN_KEY or SUPABASE_SERVICE_ROLE_KEY' });
  }
  if (req.get('x-admin-key') !== ADMIN_KEY) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  if (!anthropic) {
    return res.status(503).json({ error: 'server is missing ANTHROPIC_API_KEY' });
  }

  const count = Math.min(Math.max(parseInt(req.body && req.body.count, 10) || 5, 1), 20);
  const status = req.body && req.body.status === 'pending' ? 'pending' : 'live';

  let batch;
  try {
    batch = await generateGistBatch(count);
  } catch (err) {
    return res.status(502).json({ error: 'generation failed: ' + err.message });
  }

  const inserted = [];
  const flagged = [];

  for (const card of batch) {
    if (!card || !card.hook || !card.text || !card.category) {
      flagged.push({ card, reason: 'missing required fields' });
      continue;
    }
    let check;
    try {
      check = await safetyCheck(card);
    } catch (err) {
      flagged.push({ card, reason: 'safety check failed: ' + err.message });
      continue;
    }
    if (!check.passed) {
      flagged.push({ card, reason: check.reason });
      continue;
    }
    const { data, error } = await supabase
      .from('gist_cards')
      .insert({
        hook: String(card.hook).trim(),
        text: String(card.text).trim(),
        category: String(card.category).trim(),
        tone_tags: Array.isArray(card.tone_tags) ? card.tone_tags.filter(Boolean) : [],
        status,
      })
      .select()
      .single();
    if (error) {
      flagged.push({ card, reason: 'insert failed: ' + error.message });
      continue;
    }
    inserted.push(data);
  }

  res.status(200).json({ requested: count, generated: batch.length, inserted, flagged });
});

app.listen(PORT, () => console.log(`GistMe server listening on ${PORT}`));
