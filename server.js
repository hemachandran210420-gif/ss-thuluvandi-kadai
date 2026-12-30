// Small, dependency-free server for the SS Thuluvandi Kadai ordering demo.
// For a public launch, put it behind HTTPS and use a managed database and notification service.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { promisify } = require('node:util');
const scrypt = promisify(crypto.scrypt);

const ROOT = __dirname;
const LOCAL_ENV_FILE = path.join(ROOT, '.env');
if (fs.existsSync(LOCAL_ENV_FILE)) {
  for (const line of fs.readFileSync(LOCAL_ENV_FILE, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
}
const DATA_DIR = path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'shop-data.json');
const PORT = Number(process.env.PORT || 3000);
const SESSION_COOKIE = 'corner_shop_session';
const sessions = new Map();
const attempts = new Map();
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };

const starterMenu = [
  { id: 'masala-toast', name: 'Masala cheese toast', price: 90, description: 'Golden, buttery toast with spiced potato and melty cheese.', emoji: '🥪', tag: 'Shop favourite', color: '#dce6d8', available: true },
  { id: 'lemon-rice', name: 'Lemon rice bowl', price: 120, description: 'Bright lemon rice, crunchy peanuts and a little sunshine.', emoji: '🍚', tag: 'Fresh today', color: '#f4e5c7', available: true },
  { id: 'filter-coffee', name: 'Filter coffee', price: 45, description: 'Strong, smooth and poured the old-fashioned way.', emoji: '☕', tag: 'Made to order', color: '#eee0d5', available: true },
  { id: 'banana-cake', name: 'Banana tea cake', price: 60, description: 'Soft, warm slice baked with ripe bananas and a hint of spice.', emoji: '🍰', tag: 'Baked this morning', color: '#e9e1cb', available: true },
  { id: 'lime-soda', name: 'Fresh lime soda', price: 50, description: 'Fresh lime, sparkling soda and just the right amount of sweet.', emoji: '🍋', tag: 'Cool & refreshing', color: '#e4edda', available: true },
  { id: 'veg-roll', name: 'Crispy veg roll', price: 80, description: 'A crisp, golden wrap filled with our house-seasoned vegetables.', emoji: '🌯', tag: 'A little crunch', color: '#eadfd0', available: true }
];

function loadData() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DATA_FILE)) fs.writeFileSync(DATA_FILE, JSON.stringify({ menu: starterMenu, orders: [], admin: null }, null, 2));
  return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
}
let data = loadData();
data.settings ||= { closedUntil: null, lateOpen: null, publicUrl: '' };
let databasePool = null;
let databaseWrites = Promise.resolve();
function saveData() {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
  if (databasePool) {
    const snapshot = JSON.stringify(data);
    databaseWrites = databaseWrites.then(() => databasePool.query('insert into public.shop_state (id, state, updated_at) values (1, $1::jsonb, now()) on conflict (id) do update set state = excluded.state, updated_at = now()', [snapshot])).catch(error => console.error('Could not save shop data to Supabase:', error.message));
  }
}
async function initializeDatabase() {
  if (!process.env.SUPABASE_DATABASE_URL) { console.log('Using local shop data. Add SUPABASE_DATABASE_URL to connect Supabase.'); return; }
  const { Pool } = require('pg');
  databasePool = new Pool({ connectionString: process.env.SUPABASE_DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000 });
  const result = await databasePool.query('select state from public.shop_state where id = 1');
  if (result.rows[0]?.state) {
    data = result.rows[0].state;
    data.settings ||= { closedUntil: null, lateOpen: null, publicUrl: '' };
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
  } else {
    await databasePool.query('insert into public.shop_state (id, state) values (1, $1::jsonb)', [JSON.stringify(data)]);
  }
  console.log('Supabase shop database connected.');
}
function localDateString(date = new Date()) { return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`; }
function shopStatus() {
  const today = localDateString(), closed = data.settings.closedUntil && data.settings.closedUntil >= today;
  const opensAt = data.settings.lateOpen?.date === today ? data.settings.lateOpen.time : '08:00';
  const addresses = Object.values(os.networkInterfaces()).flat().filter(info => info && info.family === 'IPv4' && !info.internal).map(info => info.address);
  const lanAddress = addresses.find(ip => /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(ip)) || addresses[0];
  return { closed: Boolean(closed), closedUntil: closed ? data.settings.closedUntil : null, opensAt, closesAt: '21:00', publicUrl: data.settings.publicUrl || '', lanUrl: lanAddress ? `http://${lanAddress}:${PORT}/` : '' };
}
function send(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(payload);
}
function cookieValue(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) { const [key, ...value] = part.trim().split('='); if (key === name) return value.join('='); }
  return '';
}
function adminSession(req) { const token = cookieValue(req, SESSION_COOKIE); const session = token && sessions.get(token); if (!session) return false; if (Date.now() - session.createdAt > 12 * 60 * 60_000) { sessions.delete(token); return false; } return true; }
function secureHeaders(res) { res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Referrer-Policy', 'same-origin'); res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()'); }
function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = ''; req.on('data', chunk => { raw += chunk; if (raw.length > 3000000) { reject(new Error('Request too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}
function cleanText(value, max) { return typeof value === 'string' ? value.trim().slice(0, max) : ''; }
function authTooFast(ip) {
  const entry = attempts.get(ip);
  if (!entry || Date.now() - entry.start > 15 * 60_000) { attempts.set(ip, { start: Date.now(), count: 1 }); return false; }
  entry.count += 1; return entry.count > 8;
}
function publicOrder(order) {
  const { customerTokenHash, email, phone, ...safe } = order;
  return safe;
}
function escapeHtml(value) { return String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
async function sendCustomerEmail(order, status) {
  if (!order.email) return { emailSent: false, emailMessage: 'This older order has no customer email address.' };
  const apiKey = process.env.RESEND_API_KEY, from = process.env.EMAIL_FROM;
  if (!apiKey || !from) return { emailSent: false, emailMessage: 'Order saved. Email sending needs to be connected first.' };
  const copy = {
    pending: ['We received your order', 'Your order is with the shop. We’ll email you again when it is confirmed.'],
    approved: ['Your order is confirmed', 'The shop has confirmed your takeaway order.'],
    ready: ['Your order is ready for pickup', 'Your order is ready. You can come by for pickup.'],
    rejected: ['An update about your order', 'The shop could not accept this order. Please contact the shop if you need help.']
  }[status];
  const pickup = new Date(`${order.pickup}:00`).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const itemLines = order.items.map(item => `${item.quantity} × ${item.name} — ₹${item.price * item.quantity}`).join('\n');
  const text = `Hi ${order.name},\n\n${copy[1]}\n\nOrder ${order.id}\nPickup: ${pickup}\n\n${itemLines}\n\nTotal: ₹${order.total}\n\nSS Thuluvandi Kadai`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#22251f"><h2>${escapeHtml(copy[0])}</h2><p>Hi ${escapeHtml(order.name)},</p><p>${escapeHtml(copy[1])}</p><p><strong>Order:</strong> ${escapeHtml(order.id)}<br><strong>Pickup:</strong> ${escapeHtml(pickup)}</p><ul>${order.items.map(item => `<li>${item.quantity} × ${escapeHtml(item.name)} — ₹${item.price * item.quantity}</li>`).join('')}</ul><p><strong>Total: ₹${order.total}</strong></p><p>SS Thuluvandi Kadai</p></div>`;
  try {
    const response = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': `corner-${order.id}-${status}` }, body: JSON.stringify({ from, to: [order.email], subject: `${copy[0]} · ${order.id}`, html, text }) });
    if (!response.ok) {
      const providerError = await response.json().catch(() => ({}));
      const safeReason = cleanText(providerError.message || providerError.name || '', 180);
      console.error(`Email provider rejected an order update (${response.status})${safeReason ? `: ${safeReason}` : ''}`);
      const message = response.status === 403
        ? 'Order saved, but Resend refused the sender/API key. Use a sender address on a domain verified in Resend, then check Resend Email Logs.'
        : 'Order saved, but the email could not be sent. Check the Resend Email Logs.';
      return { emailSent: false, emailMessage: message };
    }
    return { emailSent: true, emailMessage: 'An email update was sent to the customer.' };
  } catch (error) { console.error('Email delivery request failed:', error.message); return { emailSent: false, emailMessage: 'Order saved, but the email service could not be reached.' }; }
}
async function handleApi(req, res, url) {
  const route = url.pathname;
  if (req.method === 'GET' && route === '/api/setup') return send(res, 200, { needsSetup: !data.admin });
  if (req.method === 'GET' && route === '/api/shop-status') return send(res, 200, shopStatus());
  if (req.method === 'GET' && route === '/api/menu') return send(res, 200, { menu: data.menu.filter(item => item.available), special: data.menu.find(item => item.available && item.dailySpecial)?.id || null });
  if (req.method === 'POST' && route === '/api/admin/setup') {
    if (data.admin) return send(res, 409, { error: 'Shop access is already set up.' });
    const body = await readBody(req); const pin = String(body.pin || '');
    if (!/^\d{6,12}$/.test(pin)) return send(res, 400, { error: 'Choose a PIN with 6 to 12 digits.' });
    const salt = crypto.randomBytes(16).toString('hex'); const hash = await scrypt(pin, salt, 64);
    data.admin = { salt, hash: hash.toString('hex') }; saveData();
    return login(req, res);
  }
  if (req.method === 'POST' && route === '/api/admin/login') {
    if (!data.admin) return send(res, 409, { error: 'Set up shop access first.' });
    if (authTooFast(req.socket.remoteAddress || 'unknown')) return send(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
    const body = await readBody(req); const pin = String(body.pin || '');
    const candidate = await scrypt(pin, data.admin.salt, 64);
    if (!crypto.timingSafeEqual(candidate, Buffer.from(data.admin.hash, 'hex'))) return send(res, 401, { error: 'That PIN did not match.' });
    attempts.delete(req.socket.remoteAddress || 'unknown'); return login(req, res);
  }
  if (req.method === 'POST' && route === '/api/admin/logout') {
    const token = cookieValue(req, SESSION_COOKIE); if (token) sessions.delete(token);
    return send(res, 200, { ok: true }, { 'Set-Cookie': `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${req.socket.encrypted ? '; Secure' : ''}` });
  }
  if (req.method === 'GET' && route === '/api/admin/session') return send(res, 200, { authenticated: Boolean(adminSession(req)), needsSetup: !data.admin });
  if (route.startsWith('/api/admin/') && !adminSession(req)) return send(res, 401, { error: 'Please sign in to the shop dashboard.' });
  if (req.method === 'GET' && route === '/api/admin/shop-settings') return send(res, 200, data.settings);
  if (req.method === 'POST' && route === '/api/admin/shop-settings') {
    const body = await readBody(req);
    if (body.action === 'close') {
      const days = Number(body.days);
      if (!Number.isInteger(days) || days < 1 || days > 30) return send(res, 400, { error: 'Choose between 1 and 30 days.' });
      const until = new Date(); until.setHours(0,0,0,0); until.setDate(until.getDate() + days - 1);
      data.settings.closedUntil = localDateString(until); data.settings.lateOpen = null;
    } else if (body.action === 'open') {
      const time = cleanText(body.opensAt, 5) || '08:00';
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || time < '08:00' || time >= '21:00') return send(res, 400, { error: 'Choose an opening time between 8:00 am and 8:45 pm.' });
      data.settings.closedUntil = null; data.settings.lateOpen = time === '08:00' ? null : { date: localDateString(), time };
    } else if (body.action === 'public-url') {
      const publicUrl = cleanText(body.publicUrl, 500);
      if (publicUrl && (!/^https:\/\//i.test(publicUrl) || /localhost|127\.0\.0\.1/i.test(publicUrl))) return send(res, 400, { error: 'Enter your public website address beginning with https://.' });
      data.settings.publicUrl = publicUrl;
    } else return send(res, 400, { error: 'Choose open, close, or public-url.' });
    saveData(); return send(res, 200, data.settings);
  }
  if (req.method === 'GET' && route === '/api/admin/email-settings') return send(res, 200, { configured: Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM), sender: process.env.EMAIL_FROM || '' });
  if (req.method === 'POST' && route === '/api/admin/email-settings') {
    const body = await readBody(req), apiKey = cleanText(body.apiKey, 200), sender = cleanText(body.sender, 254);
    if (!/^re_[A-Za-z0-9_-]{10,}$/.test(apiKey)) return send(res, 400, { error: 'Enter a valid Resend API key.' });
    if (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(sender)) return send(res, 400, { error: 'Enter the sender email address you set up with Resend.' });
    fs.writeFileSync(LOCAL_ENV_FILE, `RESEND_API_KEY=${apiKey}\nEMAIL_FROM=${sender}\n`, { mode: 0o600 });
    process.env.RESEND_API_KEY = apiKey; process.env.EMAIL_FROM = sender;
    return send(res, 200, { configured: true, sender, message: 'Email sending is connected on this computer.' });
  }
  if (req.method === 'GET' && route === '/api/admin/orders') return send(res, 200, { orders: data.orders.map(({ customerTokenHash, ...o }) => ({ ...o, email: o.email || 'No email on older order' })) });
  if (req.method === 'DELETE' && route === '/api/admin/orders/history') {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const before = data.orders.length;
    data.orders = data.orders.filter(order => order.status === 'pending' || new Date(order.createdAt) >= today);
    const deleted = before - data.orders.length;
    if (deleted) saveData();
    return send(res, 200, { deleted, message: `${deleted} past completed order${deleted === 1 ? '' : 's'} deleted. Pending orders were kept.` });
  }
  if (req.method === 'GET' && route === '/api/admin/menu') return send(res, 200, { menu: data.menu });
  if (req.method === 'POST' && route === '/api/admin/menu') {
    const body = await readBody(req), name = cleanText(body.name, 50), price = Number(body.price);
    if (!name || !Number.isSafeInteger(price) || price < 1 || price > 100000) return send(res, 400, { error: 'Enter an item name and a whole-number price.' });
    const image = typeof body.image === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(body.image) && body.image.length <= 2100000 ? body.image : '';
    if (!image) return send(res, 400, { error: 'Choose a PNG, JPG, or WebP food photo up to 1.5 MB.' });
    const item = { id: crypto.randomUUID(), name, price, description: cleanText(body.description, 100) || 'Made fresh at our shop today.', image, tag: 'Made fresh', color: '#e6e9df', available: true, soldOut: false, dailySpecial: false };
    data.menu.push(item); saveData(); return send(res, 201, { item });
  }
  const menuMatch = route.match(/^\/api\/admin\/menu\/([\w-]+)$/);
  if (menuMatch && req.method === 'PATCH') {
    const item = data.menu.find(i => i.id === menuMatch[1]); if (!item) return send(res, 404, { error: 'Menu item not found.' });
    const body = await readBody(req);
    if ('name' in body) { const name = cleanText(body.name, 50); if (!name) return send(res, 400, { error: 'Item name cannot be empty.' }); item.name = name; }
    if ('description' in body) item.description = cleanText(body.description, 100);
    if ('emoji' in body) item.emoji = cleanText(body.emoji, 4) || '🍽️';
    if ('image' in body) {
      if (typeof body.image !== 'string' || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(body.image) || body.image.length > 2100000) return send(res, 400, { error: 'Choose a PNG, JPG, or WebP image up to 1.5 MB.' });
      item.image = body.image;
    }
    if ('price' in body) { const price = Number(body.price); if (!Number.isSafeInteger(price) || price < 1 || price > 100000) return send(res, 400, { error: 'Price must be a whole number between ₹1 and ₹100,000.' }); item.price = price; }
    if ('available' in body) item.available = Boolean(body.available);
    if ('soldOut' in body) item.soldOut = Boolean(body.soldOut);
    if ('dailySpecial' in body) { data.menu.forEach(other => { other.dailySpecial = false; }); item.dailySpecial = Boolean(body.dailySpecial); }
    saveData(); return send(res, 200, { item });
  }
  if (menuMatch && req.method === 'DELETE') { data.menu = data.menu.filter(i => i.id !== menuMatch[1]); saveData(); return send(res, 200, { ok: true }); }
  if (req.method === 'POST' && route === '/api/orders') {
    const body = await readBody(req), name = cleanText(body.name, 50), email = cleanText(body.email, 254), pickup = cleanText(body.pickup, 60), note = cleanText(body.note, 200);
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !pickup || !Array.isArray(body.items) || !body.items.length || body.items.length > 30) return send(res, 400, { error: 'Add your name, a valid email address, pickup date and time, and at least one menu item.' });
    const pickupMatch = pickup.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
    if (!pickupMatch) return send(res, 400, { error: 'Choose a valid pickup date and time.' });
    const [, year, month, day, hourText, minuteText] = pickupMatch, yearNum = Number(year), monthNum = Number(month), dayNum = Number(day), hour = Number(hourText), minute = Number(minuteText), pickupDate = new Date(yearNum, monthNum - 1, dayNum, hour, minute);
    const pickupDay = `${year}-${month}-${day}`, status = shopStatus(), pickupOpens = pickupDay === localDateString() ? status.opensAt : '08:00';
    if (status.closedUntil && pickupDay <= status.closedUntil) return send(res, 400, { error: `The shop is closed through ${status.closedUntil}. Please choose a later pickup date.` });
    if (pickupDate.getFullYear() !== yearNum || pickupDate.getMonth() !== monthNum - 1 || pickupDate.getDate() !== dayNum || pickupDate.getHours() !== hour || pickupDate.getMinutes() !== minute || pickupDate <= new Date() || `${hourText}:${minuteText}` < pickupOpens || hour > 21 || (hour === 21 && minute > 0) || minute % 15 !== 0) return send(res, 400, { error: `Choose a future pickup time from ${pickupOpens} to 9:00 pm, in 15-minute steps.` });
    const items = [];
    for (const requested of body.items) {
      const item = data.menu.find(i => i.id === requested.id && i.available && !i.soldOut), quantity = Number(requested.quantity);
      if (!item || !Number.isInteger(quantity) || quantity < 1 || quantity > 30) return send(res, 400, { error: 'A menu item changed. Please refresh the menu and try again.' });
      items.push({ id: item.id, name: item.name, price: item.price, quantity });
    }
    const customerToken = crypto.randomBytes(32).toString('hex');
    const order = { id: `CC-${crypto.randomBytes(3).toString('hex').toUpperCase()}`, name, email, pickup, note, items, total: items.reduce((sum, i) => sum + i.price * i.quantity, 0), status: 'pending', createdAt: new Date().toISOString(), customerTokenHash: crypto.createHash('sha256').update(customerToken).digest('hex') };
    data.orders.unshift(order); saveData(); const emailResult = await sendCustomerEmail(order, 'pending'); return send(res, 201, { order: publicOrder(order), customerToken, ...emailResult });
  }
  const orderMatch = route.match(/^\/api\/orders\/([\w-]+)$/);
  if (req.method === 'POST' && route === '/api/orders/lookup') {
    const body = await readBody(req), id = cleanText(body.id, 30).toUpperCase();
    const order = data.orders.find(o => o.id === id);
    if (!order) return send(res, 404, { error: 'We could not find an order with that number.' });
    return send(res, 200, { order: publicOrder(order) });
  }
  if (orderMatch && req.method === 'GET') {
    const order = data.orders.find(o => o.id === orderMatch[1]); const token = url.searchParams.get('token') || '';
    if (!order || !token || !crypto.timingSafeEqual(Buffer.from(order.customerTokenHash), Buffer.from(crypto.createHash('sha256').update(token).digest('hex')))) return send(res, 404, { error: 'Order not found.' });
    return send(res, 200, { order: publicOrder(order) });
  }
  const statusMatch = route.match(/^\/api\/admin\/orders\/([\w-]+)$/);
  if (statusMatch && req.method === 'DELETE') {
    const index = data.orders.findIndex(o => o.id === statusMatch[1]); if (index < 0) return send(res, 404, { error: 'Order not found.' });
    data.orders.splice(index, 1); saveData(); return send(res, 200, { deleted: true });
  }
  if (statusMatch && req.method === 'PATCH') {
    const order = data.orders.find(o => o.id === statusMatch[1]); if (!order) return send(res, 404, { error: 'Order not found.' });
    const body = await readBody(req); if (!['approved', 'ready', 'rejected'].includes(body.status)) return send(res, 400, { error: 'Unknown order status.' });
    if (order.status === 'pending' && !['approved', 'rejected'].includes(body.status)) return send(res, 409, { error: 'Approve or decline the order first.' });
    if (order.status === 'approved' && !['ready', 'rejected'].includes(body.status)) return send(res, 409, { error: 'This order is already confirmed.' });
    if (order.status === 'ready' && body.status !== 'approved') return send(res, 409, { error: 'Mark this order as not ready before changing it again.' });
    order.status = body.status; order.updatedAt = new Date().toISOString(); saveData(); const emailResult = await sendCustomerEmail(order, body.status); return send(res, 200, { order: publicOrder(order), ...emailResult });
  }
  return send(res, 404, { error: 'Not found.' });
}
function login(req, res) {
  const token = crypto.randomBytes(32).toString('hex'); sessions.set(token, { createdAt: Date.now() });
  return send(res, 200, { ok: true }, { 'Set-Cookie': `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${req.socket.encrypted ? '; Secure' : ''}` });
}

const server = http.createServer(async (req, res) => {
  secureHeaders(res);
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (!['GET', 'HEAD'].includes(req.method)) return send(res, 405, { error: 'Method not allowed.' });
    const requested = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    if (!new Set(['index.html', 'admin.html', 'styles.css', 'app.js', 'admin.js']).has(requested)) return send(res, 404, { error: 'Page not found.' });
    const file = path.resolve(ROOT, requested);
    if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: 'Page not found.' });
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  } catch (error) {
    if (!res.headersSent) send(res, error.message === 'Invalid JSON' ? 400 : 500, { error: error.message === 'Invalid JSON' ? error.message : 'Something went wrong.' });
  }
});
initializeDatabase().then(() => server.listen(PORT, '0.0.0.0', () => console.log(`SS Thuluvandi Kadai is running at http://localhost:${PORT}`))).catch(error => { console.error('Could not connect to Supabase. Check SUPABASE_DATABASE_URL:', error.message); process.exitCode = 1; });
