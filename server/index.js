const path = require('path');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');

const PORT = process.env.PORT || 3000;
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://saqogelaxxqharfiabsw.supabase.co';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const ADMIN_KEY = process.env.ADMIN_KEY;

const supabase = SERVICE_ROLE_KEY
  ? createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } })
  : null;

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

app.listen(PORT, () => console.log(`GistMe server listening on ${PORT}`));
