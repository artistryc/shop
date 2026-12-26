#!/usr/bin/env node
/* ArtistryC: Google pages builder
   ------------------------------------------------------------------
   Reads products.json and writes, into the output folder:
     /p/<name>-<id>/index.html     one real, fast page for EVERY product (what Google can index)
     /category/<name>/...          browse pages with plain links (how Google finds the products)
     /index.html                   a simple home page for this address
     /sitemap.xml + sitemap-*.xml  the list of pages for Google Search Console
     /merchant-feed.xml            the product list for Google Merchant Center (Google Shopping)
     /products-first.json          the newest products only: lets the store show its first screen fast
     /catalog-lite.json            every product without the long text and extra photos (much smaller); p/<slug>/d.json holds those for one product
     /robots.txt, /CNAME, /seo-report.txt
   You never run this by hand: the GitHub Action (.github/workflows/seo-build.yml) runs it.
   Settings live in seo/site.config.json. No packages are needed (plain Node 20). */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// <<SHARED-BEGIN>> (this block is copied word-for-word into the storefront pages so both always make the same web address)
function slugify(s) {
  return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
function cleanTitle(t) {
  var s = String(t || '');
  s = s.replace(/https?:\/\/\S+/g, ' ');
  s = s.replace(/[#@][\p{L}\p{N}_]+/gu, ' ');                                   // #hashtags and @mentions
  s = s.replace(/\p{Extended_Pictographic}|[\uFE0F\u200D]/gu, ' ');              // emoji
  s = s.replace(/\b(?:0?[1-9]|[12]\d|3[01])[-\/.](?:0?[1-9]|1[0-2])[-\/.](?:\d{4}|\d{2})\b/g, ' '); // dates such as 23-12-25
  s = s.replace(/\(?\s*(?:\u20B9|rs\.?|inr)\s*[\d,]+(?:\.\d+)?\s*\)?/gi, ' ');     // prices typed into the title
  s = s.replace(/\b(?:whats\s?app|call|dm|msg|message)\b[\s:.\-]*(?:us\s*)?(?:on|at|no\.?|number)?[\s:.\-]*(?:\+?91[\s-]?)?\d{10}\b/gi, ' ');
  s = s.replace(/(?:\+?91[\s-]?)?\b\d{10}\b/g, ' ');                           // phone numbers
  s = s.replace(/\bwhats\s?app\b/gi, ' ').replace(/\bartistryc(?:\.in)?\b/gi, ' ');
  s = s.replace(/\b(?:free shipping|free delivery|best price)\b/gi, ' ');
  s = s.replace(/!+/g, ' ');
  s = s.replace(/\s+(?:for\s+)?order\s*$/i, ' ');
  s = s.replace(/\s+/g, ' ').trim().replace(/^[\s\-\u2013\u2014|,.:;]+|[\s\-\u2013\u2014|,.:;]+$/g, '');
  if (!s) s = 'Designer ethnic wear';
  var letters = s.replace(/[^A-Za-z]/g, '');
  if (letters.length > 8 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.7) {
    s = s.toLowerCase().replace(/(^|[\s(\-\/])([a-z])/g, function (m, a, b) { return a + b.toUpperCase(); });
  }
  s = s.replace(/(\w)'S\b/g, "$1's");
  if (s.length > 150) { s = s.slice(0, 150).replace(/\s+\S*$/, ''); }
  return s;
}
function lqSvgUri(lq) { // a tiny blurred colour mosaic (12 cells) drawn as an SVG: shows instantly, before the real photo arrives
  var cells = String(lq || '').split('|')[1];
  if (!cells || cells.length !== 36) return '';
  var r = '', i;
  for (i = 0; i < 12; i++) r += '<rect x="' + (i % 4) + '" y="' + Math.floor(i / 4) + '" width="1" height="1" fill="#' + cells.substr(i * 3, 3) + '"/>';
  var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 3" preserveAspectRatio="none"><filter id="b" x="0" y="0" width="100%" height="100%"><feGaussianBlur stdDeviation=".55"/></filter><g filter="url(#b)">' + r + '</g></svg>';
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}
function productSlug(item) {
  var t = slugify(cleanTitle(item.title)).slice(0, 60).replace(/-+$/, '');
  var k = String(item.id).toLowerCase().replace(/[^a-z0-9]/g, '').slice(-12);   // the END of the id: ids such as ARTISTRYC-20260919-204654-5068 all START the same, only their end tells them apart
  return (t ? t + '-' : '') + k;
}
// <<SHARED-END>>

const HERE = path.dirname(fileURLToPath(import.meta.url));
const repoDir = path.resolve(process.argv[2] || '.');
const outDir = path.resolve(process.argv[3] || '_site');

// ---------- settings ----------
const DEFAULTS = {
  siteUrl: 'https://shop.artistryc.in',
  storeUrl: 'https://artistryc.in',
  brandName: 'ArtistryC',
  tagline: 'Indian ethnic wear boutique marketplace',
  whatsappNumber: '919619659727',
  currency: 'INR',
  productsFile: 'products.json',
  ga4MeasurementId: 'G-4QRB1X9WMF',
  listingPath: 'products',   // the plain listing page: shop.artistryc.in/products/  (was /designs/)
  itemWord: 'products',      // wording on Google pages: "All products", "Newest products"
  headCode: '', bodyStartCode: '', footerCode: '',   // your own code on every built page. Paste only code you trust.
  googleTagIds: [],   // extra Google tag ids, e.g. ["AW-123456789"]
  gtmContainerId: '',   // e.g. GTM-XXXXXXX : Google Tag Manager on every product page (add any custom code inside GTM)
  categoryPageSize: 60,
  seoGate: true,               // true = offer Google only pages worth indexing (see the quality gate below); false = offer every page as before
  minDescriptionChars: 60,     // a description shorter than this does not count as real text
  sitemapChunk: 2000,
  firstPageCount: 24,
  askAndOrderAvailability: 'in_stock',   // in_stock | out_of_stock | backorder
  returnPolicyUrl: '', shippingPolicyUrl: '', privacyPolicyUrl: '', contactUrl: '',
  googleSiteVerification: [],
  categoryMap: {},
  directoryFile: 'platform/directory.json',
  typesFile: 'platform/types.json',
  enrichmentFile: 'data/enrichment.json',
  platformApiUrl: '',            // your Apps Script web app address (used by the privacy-request form)
  turnstileSiteKey: '',          // only if you switched Cloudflare Turnstile on in the platform
  legal: { reviewedByOwner: false, legalName: '', address: '', email: '', phone: '', grievanceOfficerName: '', grievanceOfficerEmail: '', grievanceOfficerPhone: '', responseDays: 7, returnsNote: '', shippingNote: '' }
};
let userCfg = {};
try { userCfg = JSON.parse(fs.readFileSync(path.join(repoDir, 'seo', 'site.config.json'), 'utf8')); }
catch (e) { console.warn('No readable seo/site.config.json, using built-in settings (' + e.message + ')'); }
const cfg = Object.assign({}, DEFAULTS, userCfg);
cfg.legal = Object.assign({}, DEFAULTS.legal, userCfg.legal || {});
cfg.siteUrl = String(cfg.siteUrl).replace(/\/+$/, '');
cfg.storeUrl = String(cfg.storeUrl).replace(/\/+$/, '');

const legalMissing = ['legalName', 'address', 'email', 'grievanceOfficerName', 'grievanceOfficerEmail'].filter(k => !String(cfg.legal[k] || '').trim());
const policyEnabled = cfg.legal.reviewedByOwner === true && !legalMissing.length;
if (policyEnabled) for (const [k, slug] of Object.entries({ returnPolicyUrl: 'returns', shippingPolicyUrl: 'shipping', privacyPolicyUrl: 'privacy', contactUrl: 'contact' })) if (!cfg[k]) cfg[k] = cfg.siteUrl + '/' + slug + '/';

const GOOGLE_CATEGORY = Object.assign({
  'Sarees': 'Apparel & Accessories > Clothing > Traditional & Ceremonial Clothing > Saris & Lehengas',
  'Lehenga Choli': 'Apparel & Accessories > Clothing > Traditional & Ceremonial Clothing > Saris & Lehengas',
  'Salwar Suits': 'Apparel & Accessories > Clothing > Traditional & Ceremonial Clothing',
  'Kurtis': 'Apparel & Accessories > Clothing > Shirts & Tops',
  'Ladies Tops': 'Apparel & Accessories > Clothing > Shirts & Tops',
  'Women Shirts': 'Apparel & Accessories > Clothing > Shirts & Tops',
  'Blouse': 'Apparel & Accessories > Clothing > Shirts & Tops',
  'Ladies Bottom': 'Apparel & Accessories > Clothing > Pants',
  'Co-ord Sets': 'Apparel & Accessories > Clothing > Outfit Sets',
  'Gowns': 'Apparel & Accessories > Clothing > Dresses',
  'Dress': 'Apparel & Accessories > Clothing > Dresses',
  'Shrugs': 'Apparel & Accessories > Clothing > Outerwear',
  'Winter Outfits': 'Apparel & Accessories > Clothing > Outerwear',
  'Dupattas': 'Apparel & Accessories > Clothing Accessories > Scarves & Shawls',
  'Mens Wear': 'Apparel & Accessories > Clothing > Traditional & Ceremonial Clothing',
  'Kidswear': 'Apparel & Accessories > Clothing > Traditional & Ceremonial Clothing',
  'Navratri Outfits': 'Apparel & Accessories > Clothing > Traditional & Ceremonial Clothing'
}, cfg.categoryMap || {});
const JEWELLERY_WORDS = /(necklace|earring|jhumk|bangle|bracelet|choker|pendant|maang|tikka|nath|anklet|payal|ring\b|jewel|haar|kada|brooch)/i;
function googleCategory(it) {
  if (it.category === 'Accessories') return JEWELLERY_WORDS.test(it.title) ? 'Apparel & Accessories > Jewelry' : 'Apparel & Accessories > Clothing Accessories';
  return GOOGLE_CATEGORY[it.category] || 'Apparel & Accessories > Clothing > Traditional & Ceremonial Clothing';
}
function genderOf(it) { return it.category === 'Mens Wear' ? 'male' : 'female'; }
function ageOf(it) { return it.category === 'Kidswear' ? 'kids' : 'adult'; }

// ---------- helpers ----------
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const xesc = s => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const ldJson = o => JSON.stringify(o).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const LP = /^[a-z0-9-]{1,30}$/.test(String(cfg.listingPath || '')) ? cfg.listingPath : 'products';
const WORD = String(cfg.itemWord || 'products').replace(/[^A-Za-z ]/g, '').slice(0, 20) || 'products';
const WORD_CAP = WORD.charAt(0).toUpperCase() + WORD.slice(1);
const write = (rel, text) => { const f = path.join(outDir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const money = n => Number(n).toLocaleString('en-IN');
const isHttps = u => /^https:\/\/[^\s]+$/i.test(String(u || ''));
const thumb = u => String(u || '').replace(/\/(originals|\d+x)\//, '/474x/');
const mid = u => String(u || '').replace(/\/(originals|\d+x)\//, '/736x/');
// if the smaller picture does not exist, the browser falls back to the original
const fallbackAttr = (small, orig) => small === orig ? '' : ` onerror="this.onerror=null;this.src='${esc(orig)}'"`;
const plain = s => String(s || '').replace(/<[^>]*>/g, ' ').replace(/[\u0000-\u001F]/g, ' ').replace(/\s+/g, ' ').trim();
const tagList = it => String(it.tags || '').split(/[,\n]/).map(x => x.trim()).filter(x => x && x.length < 60 && !/^(women|men|kids) ?wear$/i.test(x));
const FILLER = new Set();   // descriptions repeated across the catalogue carry no information
function buildDescription(it, forFeed) {
  const real = plain(it.desc);
  if (real.length >= 60 && !FILLER.has(real)) return real.slice(0, 4900);
  const t = seoTitle(it), tags = tagList(it).slice(0, 6);
  let d = t + '. ' + (it.category ? it.category + ' from ' : 'From ') + cfg.brandName + '.';
  if (tags.length) d += ' Style: ' + tags.join(', ') + '.';
  if (real && real.length < 60 && !FILLER.has(real)) d += ' ' + real.replace(/[.\s]*$/, '') + '.';
  if (!forFeed) d += ' Ask on WhatsApp for size, colour options and delivery.';
  return d.slice(0, 4900);
}
// ---- Colours, "Good for" and "How to style it": ONLY from what the seller or master wrote or approved in the Sheet / dashboard
// (Colors column, Tags, Shopper tip). The photo analysis never shows on a page by itself; it only makes suggestions in the Sheet.
// The same word lists are used in the shop app, so the product page and the pop-up always agree.
const COLOUR_WORDS = ['red','maroon','wine','burgundy','pink','hot pink','rani','magenta','orange','rust','mustard','yellow','lemon','lime green','green','bottle green','olive','mint','sea green','teal','turquoise','sky blue','blue','royal blue','navy','purple','violet','lavender','mauve','brown','coffee','beige','cream','ivory','off white','white','grey','gray','black','gold','silver','peach','coral','multicolour','multicolor','multi'];
const OCCASION_WORDS = ['wedding','bridal','bride','haldi','mehendi','mehndi','sangeet','engagement','reception','festive','festival','diwali','navratri','garba','eid','karwa chauth','party','cocktail','office','work wear','daily wear','casual','puja','pooja','travel','brunch','evening'];
const titleCase = x => String(x).replace(/\b[a-z]/g, m => m.toUpperCase());
const wordsIn = (tags, list) => { const out = []; for (const t of tags) { const l = t.toLowerCase(); const w = list.filter(x => new RegExp('(^|[^a-z])' + x + '([^a-z]|$)').test(l)); if (w.length && !out.some(o => o.toLowerCase() === t.toLowerCase())) out.push(t); } return out; };
const hideOf = it => new Set(String(it.hide || '').split(/[,\s]+/).filter(Boolean));   // c = colours, g = good for, s = how to style
// A tag that is only colour words ("Mustard Yellow") is kept whole; otherwise the colour words found in it are used ("Green zari saree" -> Green).
function coloursFromTags(tags) {
  const out = [];
  for (const t of tags) {
    const hit = COLOUR_WORDS.filter(w => new RegExp('(^|[^a-z])' + w + '([^a-z]|$)', 'i').test(t));
    if (!hit.length) continue;
    const rest = t.toLowerCase(); let left = rest; hit.sort((a, b) => b.length - a.length).forEach(w => { left = left.split(w).join(' '); });
    const found = /[a-z]/.test(left.replace(/\b(and|with|in|of|colou?r)\b/g, '')) ? hit.filter((w, i) => !hit.some((o, j) => j !== i && o.length > w.length && o.indexOf(w) !== -1)) : [t];
    found.forEach(x => { const v = titleCase(x); if (!out.some(o => o.toLowerCase() === v.toLowerCase())) out.push(v); });
  }
  return out;
}
function infoOf(it) {
  const hide = hideOf(it), tags = tagList(it);
  const own = (Array.isArray(it.colors) ? it.colors : []).map(x => String(x).trim()).filter(Boolean);
  return {
    colors: hide.has('c') ? [] : (own.length ? own : coloursFromTags(tags)),
    good: hide.has('g') ? [] : wordsIn(tags, OCCASION_WORDS).map(titleCase),
    style: hide.has('s') ? [] : String(it.shopperTip || '').split(/\n|\||;/).map(x => x.trim()).filter(Boolean).slice(0, 5)
  };
}
const colorsOf = it => { const own = (Array.isArray(it.colors) ? it.colors : []).map(x => String(x).trim()).filter(Boolean); return own.length ? own : coloursFromTags(tagList(it)); };   // the Google / Meta feeds always get the colour, even when the page hides it
const sizesOf = it => (Array.isArray(it.sizes) ? it.sizes : []).map(x => String(x).trim()).filter(Boolean);
function availabilityOf(it) {
  if (it.stock === 'Out of Stock') return 'out_of_stock';
  if (it.stock === 'Pre-Order') return 'backorder';
  if (it.stock === 'In Stock') return 'in_stock';
  return cfg.askAndOrderAvailability;
}
const SCHEMA_AVAIL = { in_stock: 'https://schema.org/InStock', out_of_stock: 'https://schema.org/OutOfStock', backorder: 'https://schema.org/BackOrder', preorder: 'https://schema.org/PreOrder' };
// The date a product was added, in the form Google wants. An unknown date gives '' (no lastmod tag): a made-up date such as "today" on every page makes Google stop trusting all the dates.
const lastmodOf = it => {
  const v = String(it.dateAdded || '').trim(); let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v), y, mo, d;
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/.exec(v))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else return '';
  const t = Date.UTC(y, mo - 1, d); if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31) || y < 2015 || t > Date.now() + 864e5) return '';
  return new Date(t).toISOString().slice(0, 10);
};

// ---------- read the products ----------
function readProducts() {
  const candidates = [cfg.productsFile, 'products.json', 'platform/products.json'];
  for (const rel of candidates) {
    const f = path.join(repoDir, rel);
    if (fs.existsSync(f)) {
      const data = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (!Array.isArray(data) || !data.length) throw new Error(rel + ' is empty or not a product list');
      console.log('Reading ' + rel + ': ' + data.length + ' products');
      return data;
    }
  }
  throw new Error('Cannot find products.json in the repository. Run "publish feeds" in your Google Sheet first.');
}

const report = [];
const warn = m => { report.push(m); console.warn('WARN ' + m); };

const raw = readProducts();
const missingIds = raw.filter(x => !x.id).length;
raw.forEach((x, i) => { if (x._row === undefined) x._row = i; if (!x.id) x.id = 'row-' + x._row; });
if (missingIds) warn(missingIds + ' products have no ID in the sheet. They still get a page, but their web address is built from the row number, so it changes if rows are inserted or sorted. Fill the ID column to keep addresses stable.');
{ // descriptions that appear on many products are filler
  const counts = new Map();
  raw.forEach(x => { const d = plain(x.desc); if (d) counts.set(d, (counts.get(d) || 0) + 1); });
  counts.forEach((n, d) => { if (n >= 15) FILLER.add(d); });
}
const items = raw.filter(x => isHttps(x.img) && String(x.title || '').trim());
if (items.length !== raw.length) warn((raw.length - items.length) + ' products skipped: no https image or no title');
items.sort((a, b) => b._row - a._row);   // newest first: the same order the store uses

// what the photo analysis found (colours, style, occasion, a description and tips), if it has run
let SITE = {};   // the logo, colours and store name chosen in the dashboard (Branding), published as platform/site.json
try { SITE = JSON.parse(fs.readFileSync(path.join(repoDir, 'platform', 'site.json'), 'utf8')) || {}; console.log('Branding: platform/site.json read'); } catch (e) { /* not published yet: built-in look */ }
const HEXC = /^#[0-9a-fA-F]{6}$/, BR = SITE.brand || {};
const BRAND = { primary: HEXC.test(BR.primary || '') ? BR.primary : '#111111', accent: HEXC.test(BR.accent || '') ? BR.accent : '#c8a04a', corners: BR.corners || 'soft', logo: /^https:\/\//.test(SITE.logoUrl || '') ? SITE.logoUrl : '', name: String(SITE.name || '').trim() };
const inkOf = c => { const n = parseInt(c.slice(1), 16), r = n >> 16 & 255, g = n >> 8 & 255, b = n & 255; return (0.299 * r + 0.587 * g + 0.114 * b) > 170 ? '#111111' : '#ffffff'; };
BRAND.ink = inkOf(BRAND.primary);
const RADIUS = { round: '30px', soft: '14px', square: '4px' }[BRAND.corners] || '14px';

let ENR = {};
try { ENR = JSON.parse(fs.readFileSync(path.join(repoDir, cfg.enrichmentFile), 'utf8')); console.log('Photo analysis: ' + Object.keys(ENR).length + ' products'); } catch (e) { /* not run yet: pages are built without it */ }
let DIRECTORY = [];
let TYPES = {};   // product types from the dashboard: analysis tier and whether the type goes to Google Shopping / Meta
try { for (const t of (JSON.parse(fs.readFileSync(path.join(repoDir, cfg.typesFile), 'utf8')).types || [])) TYPES[t.id] = t; } catch (e) { /* no types published yet: every product is treated as a garment, as before */ }
const typeOfItem = it => (it.type && TYPES[it.type]) || null;
try { DIRECTORY = JSON.parse(fs.readFileSync(path.join(repoDir, cfg.directoryFile), 'utf8')); if (!Array.isArray(DIRECTORY)) DIRECTORY = []; } catch (e) { /* no vendor directory yet */ }


// ---------- quality gate: which pages are offered to Google ----------
// Google skips pages that are the same as another page, have no price, or have almost no text of their own. Offering thousands of those makes Google
// slow down on the whole site. So:
//   - duplicate products (the same photo) -> ONE is offered; the others stay reachable but point to it (rel=canonical) and are not in the sitemap
//   - products with no price, or with no real description -> the page still works for shoppers but says noindex and is not in the sitemap, until the seller fills it in
// Nothing is deleted. Set "seoGate": false in seo/site.config.json to switch the gate off.
const GATE = new Map();   // item -> { status: 'duplicate' | 'no-price' | 'thin', keeper }
const gateOn = cfg.seoGate !== false, MINDESC = Number(cfg.minDescriptionChars) || 60;
const normTitle = s => cleanTitle(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const normImg = u => String(u || '').split('#')[0].split('?')[0].toLowerCase();
const hasRealText = it => { const d = plain(it.desc); return (d.length >= MINDESC && !FILLER.has(d)) || String(it.shopperTip || '').trim().length >= 40; };
const qualityScore = it => (Number(it.price) > 0 ? 1000 : 0) + (hasRealText(it) ? 500 : 0) + (it.stock === 'Out of Stock' ? 0 : 100) + Math.min(plain(it.desc).length, 99) + Math.min(Array.isArray(it.additionalImages) ? it.additionalImages.length : 0, 9);
const DUP_GROUPS = [], BIG_GROUPS = [];
if (gateOn) {
  const parent = items.map((_, i) => i), find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; }, first = new Map();
  items.forEach((it, i) => {
    const keys = ['i:' + normImg(it.img)];   // a duplicate is the SAME PHOTO. The same title with a different photo is a different design (many sellers list one design per photo), so it is kept
    keys.forEach(k => { if (first.has(k)) parent[find(i)] = find(first.get(k)); else first.set(k, i); });
  });
  const groups = new Map(); items.forEach((it, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(it); });
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    if (g.length > 10) { BIG_GROUPS.push(g); continue; }   // ten or more sharing one photo is probably a placeholder photo, not real duplicates: not collapsed
    g.sort((a, b) => qualityScore(b) - qualityScore(a) || a._row - b._row || String(a.id).localeCompare(String(b.id)));
    DUP_GROUPS.push(g); g.slice(1).forEach(x => GATE.set(x, { status: 'duplicate', keeper: g[0] }));
  }
  for (const it of items) if (!GATE.has(it)) { if (!(Number(it.price) > 0)) GATE.set(it, { status: 'no-price' }); else if (!hasRealText(it)) GATE.set(it, { status: 'thin' }); }
}
const statusOf = it => (GATE.get(it) || {}).status || 'ok';
let listed = items.filter(it => statusOf(it) === 'ok');
if (gateOn && !listed.length) { warn('The quality gate would leave no page for Google (no product has a price and a real description), so it is off for this build. Fill in prices and descriptions.'); listed = items.filter(it => statusOf(it) !== 'duplicate'); }
if (gateOn) { if (BIG_GROUPS.length) warn(BIG_GROUPS.length + ' group(s) of more than 10 products share one photo (for example a placeholder photo). They are NOT treated as duplicates; check the first: ' + BIG_GROUPS[0].slice(0, 3).map(x => x.id).join(', ')); }
// Designs that share one title (a seller lists one product with 60 photos, one row per photo) would be 60 near-identical pages. In the pages Google sees, each gets
// a design number ("... · Design 7"), numbered by the order the seller added them. The shop app and the Sheet keep the seller's own title.
const SEO_TITLE = new Map();
{
  const byTitle = new Map();
  for (const it of items) { if (statusOf(it) === 'duplicate') continue; const k = (it.vendorCode || '') + '|' + normTitle(it.title); if (!byTitle.has(k)) byTitle.set(k, []); byTitle.get(k).push(it); }
  for (const g of byTitle.values()) { if (g.length < 2) continue; g.sort((a, b) => (Number(a._row) || 0) - (Number(b._row) || 0) || String(a.id).localeCompare(String(b.id))); g.forEach((it, i) => SEO_TITLE.set(it, cleanTitle(it.title) + ' · Design ' + (i + 1))); }
}
const seoTitle = it => SEO_TITLE.get(it) || cleanTitle(it.title);
// what a page tells Google: its own address, or the address of the product it duplicates, or noindex while it is thin
function indexMode(it) {
  const g = GATE.get(it);
  if (!g) return { canon: urlOf(it) };
  if (g.status === 'duplicate' && statusOf(g.keeper) === 'ok') return { canon: urlOf(g.keeper) };
  return { canon: urlOf(it), robots: 'noindex,follow' };
}

// unique web addresses, or stop (a clash would make two products share one page)
const slugOf = new Map(), seen = new Map();
for (const it of items) {
  const s = productSlug(it);
  if (seen.has(s)) throw new Error('Two products would share the web address "' + s + '" (ids ' + seen.get(s) + ' and ' + it.id + ')');
  seen.set(s, it.id); slugOf.set(it, s);
}
// Settings typed in the Sheet ("Website Settings" tab) override the config file.
try {
  const o = JSON.parse(fs.readFileSync(path.join(repoDir, 'platform', 'settings.json'), 'utf8')) || {}, list = v => String(v).split(',').map(x => x.trim()).filter(Boolean);
  for (const k of ['ga4MeasurementId', 'gtmContainerId', 'headCode', 'bodyStartCode', 'footerCode', 'hosting']) if (o[k]) cfg[k] = o[k];
  for (const k of ['googleTagIds', 'googleSiteVerification']) if (o[k]) cfg[k] = list(o[k]);
  if (o.themeInk || o.themePaper || o.themeFont) cfg.theme = { ...cfg.theme, ...(o.themeInk && { ink: o.themeInk }), ...(o.themePaper && { paper: o.themePaper }), ...(o.themeFont && { font: o.themeFont }) };
} catch (e) { /* none published */ }
// hosting: "server" builds one page per product; "static" gives each product a unique # link into the shop instead.
if (cfg.hosting) cfg.productPages = cfg.hosting === 'server';
const urlOf = it => cfg.productPages === false ? cfg.siteUrl + '/#pin=' + encodeURIComponent(it.id) : cfg.siteUrl + '/p/' + slugOf.get(it) + '/';

const cats = new Map();
for (const it of listed) { const c = it.category || 'Other'; if (!cats.has(c)) cats.set(c, []); cats.get(c).push(it); }
for (const it of items) { const c = it.category || 'Other'; if (!cats.has(c)) cats.set(c, items.filter(x => (x.category || 'Other') === c && statusOf(x) !== 'duplicate')); }   // a category with no good page yet still gets a page, so no link points nowhere
const catSlugs = new Map([...cats.keys()].map(c => [c, slugify(c) || 'other']));
const catUrl = (c, page) => cfg.siteUrl + '/category/' + catSlugs.get(c) + '/' + (page > 1 ? 'page/' + page + '/' : '');

// The two small browser scripts for the listing pages (search and filters). They live inside this file because seller repositories download only this file.
const LISTING_JS = String.raw`/* ArtistryC listing: search, category chips, filters and "load more" for /products/ and each /vendor/<name>/ page.
   Needs only <div id="lv" data-src="/listing/....json"> on the page. Without it (or if the file cannot load) the plain page stays as it is. */
(function () {
  var root = document.getElementById('lv'); if (!root) return;
  var SRC = root.getAttribute('data-src'), FIXED = root.getAttribute('data-vendor') === '1', STEP = 48;
  var plain = document.getElementById('sp');
  var D = null, view = [], shown = STEP, F = { q: '', cat: '', ven: '', size: '', color: '', price: '', sort: 'new', stock: false };
  var BANDS = [['', 'Any price'], ['0-500', 'Under \u20B9500'], ['500-1000', '\u20B9500 \u2013 \u20B91,000'], ['1000-2000', '\u20B91,000 \u2013 \u20B92,000'], ['2000-5000', '\u20B92,000 \u2013 \u20B95,000'], ['5000-', 'Above \u20B95,000']];
  var ui = {}, gridDone = 0, obs = null;

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function thumb(u) { return String(u || '').replace(/\/(originals|\d+x)\//, '/474x/'); }
  function money(n) { return Number(n).toLocaleString('en-IN'); }
  function low(s) { return String(s || '').toLowerCase(); }

  function readUrl() {
    var p = new URLSearchParams(location.search);
    F.q = p.get('q') || ''; F.cat = p.get('cat') || ''; F.ven = p.get('seller') || ''; F.size = p.get('size') || ''; F.color = p.get('color') || '';
    F.price = p.get('price') || ''; F.sort = p.get('sort') || 'new'; F.stock = p.get('stock') === '1';
  }
  function saveUrl() {
    var p = new URLSearchParams();
    if (F.q) p.set('q', F.q); if (F.cat) p.set('cat', F.cat); if (F.ven && !FIXED) p.set('seller', F.ven); if (F.size) p.set('size', F.size); if (F.color) p.set('color', F.color);
    if (F.price) p.set('price', F.price); if (F.sort !== 'new') p.set('sort', F.sort); if (F.stock) p.set('stock', '1');
    var s = p.toString(); try { history.replaceState(null, '', location.pathname + (s ? '?' + s : '')); } catch (e) { /* not allowed here: the filters still work */ }
  }

  function prepare() {
    var it = D.it;
    for (var i = 0; i < it.length; i++) {
      var r = it[i];
      r[10] = low(r[1] + ' ' + D.cats[r[4]] + ' ' + D.vens[r[5]].n + ' ' + r[9] + ' ' + r[7].join(' '));
    }
  }

  function topValues(idx, limit) {
    var n = {}, label = {};
    D.it.forEach(function (r) { r[idx].forEach(function (v) { var k = low(v).trim(); if (!k) return; n[k] = (n[k] || 0) + 1; if (!label[k]) label[k] = String(v).trim(); }); });
    return Object.keys(n).sort(function (a, b) { return n[b] - n[a]; }).slice(0, limit).map(function (k) { return [k, label[k], n[k]]; });
  }

  function matches(r, skip) {
    if (F.stock && r[6] === 1) return false;
    if (skip !== 'cat' && F.cat !== '' && D.cats[r[4]] !== F.cat) return false;
    if (F.ven !== '' && !FIXED && String(r[5]) !== F.ven) return false;
    if (F.size && !r[8].some(function (s) { return low(s).trim() === F.size; })) return false;
    if (F.color && !r[7].some(function (s) { return low(s).trim() === F.color; })) return false;
    if (F.price) {
      var b = F.price.split('-'), lo = Number(b[0]) || 0, hi = b[1] ? Number(b[1]) : Infinity;
      if (!(r[2] > 0) || r[2] < lo || r[2] >= hi) return false;
    }
    if (F.q) {
      var words = low(F.q).split(/\s+/).filter(Boolean);
      for (var i = 0; i < words.length; i++) if (r[10].indexOf(words[i]) === -1) return false;
    }
    return true;
  }

  function compute() {
    view = D.it.filter(function (r) { return matches(r); });
    if (F.sort === 'pl') view = view.map(function (r, i) { return [r, i]; }).sort(function (a, b) { var x = a[0][2] || Infinity, y = b[0][2] || Infinity; return x - y || a[1] - b[1]; }).map(function (x) { return x[0]; });
    if (F.sort === 'ph') view = view.map(function (r, i) { return [r, i]; }).sort(function (a, b) { return (b[0][2] || 0) - (a[0][2] || 0) || a[1] - b[1]; }).map(function (x) { return x[0]; });
  }

  function card(r, eager) {
    var a = el('a', 'card'); a.href = '/p/' + r[0] + '/';
    var im = el('div', 'im'), img = document.createElement('img');
    var t = thumb(r[3]); img.src = t; img.alt = r[1]; img.width = 474; img.height = 632; img.decoding = 'async'; if (!eager) img.loading = 'lazy';
    if (t !== r[3]) img.onerror = function () { img.onerror = null; img.src = r[3]; };
    im.appendChild(img); a.appendChild(im); a.appendChild(el('div', 'nm', r[1]));
    if (r[2] > 0) a.appendChild(el('div', 'pr', '\u20B9' + money(r[2])));
    return a;
  }

  function renderGrid(reset) {
    if (reset) { ui.grid.textContent = ''; gridDone = 0; }
    var end = Math.min(shown, view.length);
    for (var i = gridDone; i < end; i++) ui.grid.appendChild(card(view[i], i < 4));
    gridDone = end;
    ui.more.hidden = gridDone >= view.length;
    ui.empty.hidden = view.length > 0;
    var total = D.it.length;
    ui.count.textContent = view.length === total ? total + ' products' : view.length + ' of ' + total + ' products';
    ui.clear.hidden = !(F.q || F.cat || F.ven || F.size || F.color || F.price || F.stock || F.sort !== 'new');
  }

  function refresh() { shown = STEP; compute(); renderGrid(true); saveUrl(); drawChips(); }

  function drawChips() {
    var n = {}; D.it.forEach(function (r) { if (matches(r, 'cat')) { var c = D.cats[r[4]]; n[c] = (n[c] || 0) + 1; } });
    var names = Object.keys(n).sort(function (a, b) { return n[b] - n[a]; });
    ui.chips.textContent = '';
    var all = el('button', F.cat === '' ? 'on' : '', 'All'); all.type = 'button'; all.onclick = function () { F.cat = ''; refresh(); }; ui.chips.appendChild(wrapLi(all));
    names.slice(0, 40).forEach(function (c) {
      var b = el('button', F.cat === c ? 'on' : '', c + ' (' + n[c] + ')'); b.type = 'button'; b.onclick = function () { F.cat = c; refresh(); }; ui.chips.appendChild(wrapLi(b));
    });
    if (F.cat && !n[F.cat]) { var z = el('button', 'on', F.cat + ' (0)'); z.type = 'button'; ui.chips.appendChild(wrapLi(z)); }
  }
  function wrapLi(x) { var li = document.createElement('li'); li.appendChild(x); return li; }

  function select(label, opts, value, onchange) {
    var s = document.createElement('select'); s.setAttribute('aria-label', label);
    opts.forEach(function (o) { var op = document.createElement('option'); op.value = o[0]; op.textContent = o[1]; if (o[0] === value) op.selected = true; s.appendChild(op); });
    s.onchange = function () { onchange(s.value); };
    return s;
  }

  function build() {
    root.textContent = '';
    var bar = el('div', 'lvbar');
    var q = document.createElement('input'); q.type = 'search'; q.placeholder = 'Search products'; q.setAttribute('aria-label', 'Search products'); q.value = F.q;
    var timer = null; q.oninput = function () { clearTimeout(timer); timer = setTimeout(function () { F.q = q.value.trim(); refresh(); }, 200); };
    bar.appendChild(q);
    if (!FIXED && D.vens.length > 1) {
      var vo = [['', 'All sellers']]; D.vens.forEach(function (v, i) { vo.push([String(i), v.n]); });
      vo.sort(function (a, b) { return a[0] === '' ? -1 : b[0] === '' ? 1 : a[1].localeCompare(b[1]); });
      bar.appendChild(select('Seller', vo, F.ven, function (v) { F.ven = v; refresh(); }));
    }
    var sizes = topValues(8, 24), colors = topValues(7, 30);
    if (sizes.length) bar.appendChild(select('Size', [['', 'Any size']].concat(sizes.map(function (x) { return [x[0], x[1]]; })), F.size, function (v) { F.size = v; refresh(); }));
    if (colors.length) bar.appendChild(select('Colour', [['', 'Any colour']].concat(colors.map(function (x) { return [x[0], x[1]]; })), F.color, function (v) { F.color = v; refresh(); }));
    bar.appendChild(select('Price', BANDS, F.price, function (v) { F.price = v; refresh(); }));
    bar.appendChild(select('Sort', [['new', 'Newest first'], ['pl', 'Price: low to high'], ['ph', 'Price: high to low']], F.sort, function (v) { F.sort = v; refresh(); }));
    var lab = el('label', 'ck'), cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = F.stock; cb.onchange = function () { F.stock = cb.checked; refresh(); };
    lab.appendChild(cb); lab.appendChild(document.createTextNode('In stock only')); bar.appendChild(lab);
    var clear = el('button', '', 'Clear filters'); clear.type = 'button'; clear.onclick = function () { F = { q: '', cat: '', ven: '', size: '', color: '', price: '', sort: 'new', stock: false }; build(); refresh(); };
    bar.appendChild(clear);
    var chips = el('ul', 'fchips'); chips.setAttribute('aria-label', 'Filter by category');
    var count = el('p', 'lvcnt'); count.setAttribute('role', 'status');
    var grid = el('div', 'grid');
    var empty = el('p', 'muted', 'No products match these filters. Try fewer filters or a different word.'); empty.hidden = true;
    var more = el('button', 'lvmore', 'Show more'); more.type = 'button'; more.onclick = function () { shown += STEP; renderGrid(false); };
    root.appendChild(bar); root.appendChild(chips); root.appendChild(count); root.appendChild(grid); root.appendChild(empty); root.appendChild(more);
    ui = { bar: bar, chips: chips, count: count, grid: grid, empty: empty, more: more, clear: clear };
    if (obs) obs.disconnect();
    if ('IntersectionObserver' in window) { obs = new IntersectionObserver(function (e) { if (e[0].isIntersecting && !more.hidden) more.click(); }, { rootMargin: '600px' }); obs.observe(more); }
  }

  fetch(SRC).then(function (r) { if (!r.ok) throw new Error('listing'); return r.json(); }).then(function (d) {
    if (!d || !Array.isArray(d.it) || !d.it.length) return;
    D = d; prepare(); readUrl();
    if (FIXED) F.ven = '';
    build(); compute(); renderGrid(true); drawChips();
    if (plain) plain.hidden = true;   // the plain page stays in the HTML for search engines; shoppers get the interactive list
  }).catch(function () { /* the plain page remains */ });
})();
`;
const VENDORS_JS = String.raw`/* ArtistryC sellers directory: search, category filter and sorting for /vendors/. The seller cards are already in the HTML; this only shows or hides them. */
(function () {
  var list = document.getElementById('vl'), bar = document.getElementById('vbar'); if (!list || !bar) return;
  var q = document.getElementById('vq'), sort = document.getElementById('vs'), chips = document.getElementById('vcats'), count = document.getElementById('vn'), none = document.getElementById('vnone');
  var cards = Array.prototype.slice.call(list.children), cat = '', text = '';
  function low(s) { return String(s || '').toLowerCase(); }
  function apply() {
    var shown = 0, words = low(text).split(/\s+/).filter(Boolean);
    cards.forEach(function (c) {
      var ok = true, hay = c.getAttribute('data-n') || '';
      if (cat && ('|' + (c.getAttribute('data-c') || '') + '|').indexOf('|' + cat + '|') === -1) ok = false;
      for (var i = 0; ok && i < words.length; i++) if (hay.indexOf(words[i]) === -1) ok = false;
      c.hidden = !ok; if (ok) shown++;
    });
    if (count) count.textContent = shown === cards.length ? cards.length + ' sellers' : shown + ' of ' + cards.length + ' sellers';
    if (none) none.hidden = shown > 0;
  }
  function order() {
    var by = sort ? sort.value : 'az';
    var sorted = cards.slice().sort(function (a, b) {
      if (by === 'most') return (Number(b.getAttribute('data-p')) - Number(a.getAttribute('data-p'))) || (a.getAttribute('data-a') || '').localeCompare(b.getAttribute('data-a') || '');
      return (a.getAttribute('data-a') || '').localeCompare(b.getAttribute('data-a') || '');
    });
    sorted.forEach(function (c) { list.appendChild(c); });
  }
  if (q) q.oninput = function () { text = q.value.trim(); apply(); };
  if (sort) sort.onchange = order;
  if (chips) Array.prototype.forEach.call(chips.querySelectorAll('button'), function (b) {
    b.onclick = function () {
      cat = b.getAttribute('data-c') || '';
      Array.prototype.forEach.call(chips.querySelectorAll('button'), function (x) { x.className = x === b ? 'on' : ''; });
      apply();
    };
  });
  bar.hidden = false; apply();
})();
`;

// ---------- page building blocks ----------
const CSS = `:root{--b:${BRAND.primary};--bi:${BRAND.ink};--ac:${BRAND.accent};--rd:${RADIUS}}*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}body{margin:0;font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#111;background:#fff}
a{color:inherit}header.top{border-bottom:1px solid #eee;padding:12px 16px;display:flex;gap:16px;align-items:center;flex-wrap:wrap}
header.top .brand{font-weight:900;letter-spacing:-.02em;font-size:20px;text-decoration:none}header.top nav{display:flex;gap:14px;font-size:14px;flex-wrap:wrap}
header.top nav a{text-decoration:none;color:#444}.wrap{max-width:1100px;margin:0 auto;padding:16px}
.crumbs{font-size:13px;color:#666;margin:0 0 12px}.crumbs a{color:#666}
h1{font-size:22px;line-height:1.25;margin:0 0 8px}h2{font-size:15px;text-transform:uppercase;letter-spacing:.06em;color:#555;margin:28px 0 12px}
.prod{display:grid;gap:20px}@media(min-width:760px){.prod{grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:start}}
.ph{aspect-ratio:3/4;background:#f2f2f2;border-radius:14px;overflow:hidden;width:100%;max-width:560px}.ph img{width:100%;height:100%;object-fit:contain;display:block}
.thumbs{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}.thumbs .t{width:72px;aspect-ratio:3/4;background:#f2f2f2;border-radius:8px;overflow:hidden}.thumbs img{width:100%;height:100%;object-fit:cover;display:block}
.price{font-size:26px;font-weight:900;margin:6px 0}.muted{color:#666;font-size:14px}.btns{display:flex;gap:10px;flex-wrap:wrap;margin:16px 0}.pdesc{margin:14px 0}.pdesc p{margin:0 0 10px;line-height:1.6}.pdesc a{color:inherit;text-decoration:underline;word-break:break-all}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:0 22px;border-radius:999px;font-weight:800;text-decoration:none;font-size:15px}
.btn.wa{background:#25d366;color:#fff}.btn.alt{background:var(--b);color:var(--bi)}.tips{margin:4px 0 0;padding-left:20px;font-size:14px;color:#333}h3{font-size:14px;margin:16px 0 6px}.tags{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0 0;padding:0;list-style:none}.tags li{font-size:12px;border:1px solid #ddd;border-radius:999px;padding:3px 10px;color:#444}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}@media(min-width:700px){.grid{grid-template-columns:repeat(4,minmax(0,1fr))}}@media(min-width:1000px){.grid{grid-template-columns:repeat(5,minmax(0,1fr))}}
.card{text-decoration:none;display:block}.card .im{aspect-ratio:3/4;background:#f2f2f2;border-radius:12px;overflow:hidden}.card img{width:100%;height:100%;object-fit:cover;display:block}
.card .nm{font-size:12px;font-weight:700;margin:6px 2px 0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.card .pr{font-size:13px;font-weight:800;margin:2px 2px 0}
.pager{display:flex;gap:8px;flex-wrap:wrap;margin:24px 0}.pager a,.pager span{min-width:40px;height:40px;display:inline-flex;align-items:center;justify-content:center;border:1px solid #ddd;border-radius:10px;text-decoration:none;font-size:14px;padding:0 10px}.pager .on{background:var(--b);color:var(--bi);border-color:var(--b)}
.chips{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0 0;padding:0;list-style:none}.chips a{display:inline-block;padding:8px 14px;border:1px solid #d1d5db;border-radius:999px;font-size:13px;text-decoration:none}
header.top{position:sticky;top:0;z-index:20;background:rgba(255,255,255,.96);backdrop-filter:blur(8px)}header.top .brand{display:inline-flex;align-items:center;gap:8px;color:var(--b)}header.top .brand img{height:34px;width:auto;max-width:150px;display:block}header.top nav a.shop{background:var(--b);color:var(--bi);padding:8px 16px;border-radius:999px;font-weight:800}
.pn{display:flex;gap:8px;align-items:center;justify-content:space-between;margin:0 0 12px;flex-wrap:wrap}.pn a{display:inline-flex;align-items:center;min-height:40px;padding:0 16px;border-radius:999px;background:#f1f1f4;text-decoration:none;font-size:14px;font-weight:700}.pn a.dis{opacity:.4;pointer-events:none}.pn .mid{display:flex;gap:8px}
.fchips{display:flex;gap:8px;overflow-x:auto;margin:0 0 14px;padding:2px 0 6px;list-style:none}.fchips a{flex:0 0 auto;white-space:nowrap;padding:8px 14px;border:1px solid #d1d5db;border-radius:999px;font-size:13px;text-decoration:none}.fchips a.on{background:var(--b);color:var(--bi);border-color:var(--b)}
header.top{box-shadow:0 1px 2px rgba(0,0,0,.06);border-bottom:1px solid #f3f4f6;padding:14px 16px}header.top .brand{letter-spacing:-.05em;font-size:20px;font-weight:900}header.top nav a:not(.shop){background:#f3f4f6;border-radius:999px;padding:8px 14px;font-weight:700;color:#111}
.stock{font-size:12px;font-weight:700;margin:2px 0 8px}.stock.ok{color:#15803d}.stock.no{color:#9ca3af}.stock.ask{color:#111}a.orig{font-size:12px;font-weight:700;text-decoration:underline}
.btn{font-weight:700;min-height:52px}.btn.wa{background:#25d366;color:#fff}.btn.alt{background:var(--b);color:var(--bi)}
footer{border-top:1px solid #eee;margin-top:36px;padding:20px 16px;font-size:13px;color:#666}footer a{margin-right:14px}
.lvbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 12px}.lvbar input[type=search]{flex:1 1 220px;min-height:44px;padding:0 16px;border:1px solid #d1d5db;border-radius:999px;font-size:16px}
.lvbar select{min-height:44px;padding:0 12px;border:1px solid #d1d5db;border-radius:999px;font-size:14px;background:#fff;max-width:100%}.lvbar label.ck{display:inline-flex;gap:6px;align-items:center;font-size:14px;min-height:44px}
.lvbar button,.lvmore{min-height:44px;padding:0 18px;border:1px solid #d1d5db;border-radius:999px;background:#fff;font-size:14px;font-weight:700;cursor:pointer}.lvmore{display:block;margin:22px auto}.lvcnt{font-size:14px;color:#666;margin:0 0 10px}
.fchips button{flex:0 0 auto;white-space:nowrap;padding:8px 14px;border:1px solid #d1d5db;border-radius:999px;font-size:13px;background:#fff;cursor:pointer}.fchips button.on{background:var(--b);color:var(--bi);border-color:var(--b)}
.vgrid{display:grid;gap:14px;grid-template-columns:1fr;list-style:none;margin:0;padding:0}@media(min-width:640px){.vgrid{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(min-width:1000px){.vgrid{grid-template-columns:repeat(3,minmax(0,1fr))}}
.vc{border:1px solid #e5e7eb;border-radius:var(--rd);padding:14px;display:flex;flex-direction:column;gap:8px}.vh{display:flex;gap:12px;align-items:center;text-decoration:none}
.lg{width:56px;height:56px;border-radius:14px;background:#f2f2f2;overflow:hidden;flex:0 0 56px;display:flex;align-items:center;justify-content:center;font-weight:900;color:#555}.lg img{width:100%;height:100%;object-fit:cover;display:block}
.vh b{display:block;font-size:16px}.vh small{color:#666;font-size:12px}.vm{font-size:13px;color:#444}.vc .tags{margin:0}.vc .tags li{font-size:11px}[hidden]{display:none!important}`;

const attrSnippet = () => `<script>(function(){try{var q=new window.URLSearchParams(location.search),s=q.get('utm_source')||(q.get('gclid')?'google':q.get('fbclid')?'facebook':''),m=q.get('utm_medium')||(q.get('gclid')?'cpc':''),h='';if(document.referrer)h=new window.URL(document.referrer).hostname;if(!s&&h&&h!==location.hostname){s=h.replace(/^www\\./,'');m='referral'}var a=JSON.parse(localStorage.getItem('attr')||'{}');if(s||!a.first){var t=[s||'direct',m,q.get('utm_campaign')||''].join('/');a.first=a.first||t;a.last=t;localStorage.setItem('attr',JSON.stringify(a))}}catch(e){}})();</script>`;
function analyticsSnippet() {
  if (!cfg.ga4MeasurementId) return attrSnippet();
  const id = cfg.ga4MeasurementId;
  // Loaded only after the page has settled (first touch, or 4 seconds), so it can never slow the first screen
  return attrSnippet() + `<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('js',new Date());gtag('config','${esc(id)}');(function(){var d=0;function go(){if(d)return;d=1;var s=document.createElement('script');s.async=1;s.src='https://www.googletagmanager.com/gtag/js?id=${esc(id)}';document.head.appendChild(s)}['scroll','touchstart','click','keydown'].forEach(function(e){addEventListener(e,go,{once:true,passive:true})});addEventListener('load',function(){setTimeout(go,4000)})})();</script>`;
}
const GTM_RE = /^GTM-[A-Z0-9]{4,12}$/;
const gtmIds = extra => [String((SITE.brand && SITE.brand.gtm) || cfg.gtmContainerId || '').trim().toUpperCase(), String(extra || '').trim().toUpperCase()].filter((x, i, a) => GTM_RE.test(x) && a.indexOf(x) === i);
function gtmHead(extra) {
  const ids = gtmIds(extra); if (!ids.length) return '';
  return ids.map(id => `<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s);j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i;f.parentNode.insertBefore(j,f)})(window,document,'script','dataLayer','${id}');</script>`).join('');
}
function gtmBody(extra) {
  return gtmIds(extra).map(id => `<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=${id}" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>`).join('');
}
const themeStyle = () => {
  const t = cfg.theme || {}, v = ['ink', 'paper', 'line', 'muted'].filter(k => /^#[0-9a-f]{3,8}$/i.test(t[k] || '')).map(k => `--${k}:${t[k]}`).join(';');
  const font = /^[A-Za-z0-9 ,'-]+$/.test(t.font || '') ? `body{font-family:${t.font}}` : '';
  return v || font ? `<style id="vendor-theme">${v ? ':root:root{' + v + '}' : ''}${font}</style>` : '';
};
function extraTags() {
  const ids = [].concat(cfg.googleTagIds || []).map(x => String(x).trim()).filter(x => /^(G|AW|GT|DC)-[A-Z0-9-]+$/i.test(x));
  return ids.length ? `<script async src="https://www.googletagmanager.com/gtag/js?id=${ids[0]}"></script><script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('js',new Date());${ids.map(i => `gtag('config','${i}');`).join('')}</script>` : '';
}
function head({ title, description, canonical, image, ogType, ld, robots, gtm }) {
  const verify = (cfg.googleSiteVerification || []).map(t => `<meta name="google-site-verification" content="${esc(t)}">`).join('');
  return `<!doctype html><html lang="en-IN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(canonical)}"><meta name="robots" content="${robots || 'index,follow,max-image-preview:large'}">${verify}${gtmHead(gtm)}
<meta property="og:site_name" content="${esc(cfg.brandName)}"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}"><meta property="og:url" content="${esc(canonical)}"><meta property="og:type" content="${ogType || 'website'}">${image ? `<meta property="og:image" content="${esc(image)}"><meta name="twitter:card" content="summary_large_image"><link rel="preconnect" href="https://i.pinimg.com" crossorigin>` : ''}
<style>${CSS}</style>${(ld || []).map(o => `<script type="application/ld+json">${ldJson(o)}</script>`).join('')}${extraTags()}${themeStyle()}${cfg.headCode || ''}</head><body>${gtmBody(gtm)}${cfg.bodyStartCode || ''}`;
}
function pageTop() {
  const nm = esc((BRAND.name || cfg.brandName).toUpperCase());
  const brandInner = BRAND.logo ? `<img src="${esc(BRAND.logo)}" alt="${esc(BRAND.name || cfg.brandName)}" height="34">` : nm;
  return `<header class="top"><a class="brand" href="${esc(cfg.siteUrl)}/">${brandInner}</a><nav aria-label="Main"><a href="${esc(cfg.siteUrl)}/${LP}/">All ${WORD}</a>${DIRECTORY.length ? `<a href="${esc(cfg.siteUrl)}/vendors/">Sellers</a>` : ''}<a class="shop" href="${esc(cfg.siteUrl)}/">Open the shop</a></nav></header>`;
}
function pageBottom() {
  const links = [['Returns', cfg.returnPolicyUrl], ['Shipping', cfg.shippingPolicyUrl], ['Privacy', cfg.privacyPolicyUrl], ['Seller privacy', policyEnabled ? cfg.siteUrl + '/privacy-vendors/' : ''], ['Privacy request', policyEnabled ? cfg.siteUrl + '/privacy-request/' : ''], ['Terms', policyEnabled ? cfg.siteUrl + '/terms/' : ''], ['Contact', cfg.contactUrl]].filter(x => x[1]).map(x => `<a href="${esc(x[1])}">${x[0]}</a>`).join('');
  return `<footer>${links}<span>&copy; ${new Date().getFullYear()} ${esc(cfg.brandName)}. Order on WhatsApp, we reply with price, size and delivery details.</span></footer>${analyticsSnippet()}${cfg.footerCode || ''}</body></html>`;
}
const lqStyle = it => { const e = ENR[it.id], u = e && lqSvgUri(e.lq); return u ? ` style="background:url('${u}') center/cover"` : ''; };
function cardHtml(it, eager) {
  return `<a class="card" href="${esc(urlOf(it))}"><div class="im"${lqStyle(it)}><img src="${esc(thumb(it.img))}" alt="${esc(seoTitle(it))}" width="474" height="632" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async"${fallbackAttr(thumb(it.img), it.img)}></div><div class="nm">${esc(cleanTitle(it.title))}</div>${it.price > 0 ? `<div class="pr">&#8377;${money(it.price)}</div>` : ''}</a>`;
}

// ---------- product pages ----------
let nProductPages = 0;
// seller trust pages (made from platform/directory.json)
const vendorSlugs = new Map(); const dirByCode = new Map(DIRECTORY.map(v => [v.vendorCode, v]));
DIRECTORY.forEach(v => { let s = slugify(v.slug || v.vendorName) || slugify(v.vendorCode); if ([...vendorSlugs.values()].includes(s)) s = s + '-' + slugify(v.vendorCode); vendorSlugs.set(v.vendorCode, s); });
const vendorUrl = code => vendorSlugs.has(code) ? cfg.siteUrl + '/vendor/' + vendorSlugs.get(code) + '/' : '';
const vendorLink = it => vendorUrl(it.vendorCode) ? `<a href="${esc(vendorUrl(it.vendorCode))}">${esc(it.vendor || cfg.brandName)}</a>` : esc(it.vendor || cfg.brandName);
const catIndex = new Map();   // item -> [list, position]
for (const [c, list] of cats) list.forEach((it, i) => catIndex.set(it, [list, i]));
for (const it of items) if (!catIndex.has(it)) { const g = GATE.get(it), k = g && g.keeper && catIndex.get(g.keeper); catIndex.set(it, k || [cats.get(it.category || 'Other') || [], -1]); }   // pages that are not offered to Google still get neighbours

// "Filter" row: every category as a chip (the current one highlighted), biggest first. Works without JavaScript.
function filterChips(current) {
  const all = [...cats.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 24);
  return '<ul class="fchips" aria-label="Filter by category"><li><a href="' + esc(cfg.siteUrl) + '/' + LP + '/">All</a></li>' + all.map(([c, l]) => `<li><a class="${c === current ? 'on' : ''}" href="${esc(catUrl(c, 1))}">${esc(c)} (${l.length})</a></li>`).join('') + '</ul>';
}
// The seller's own description, kept as they wrote it: line breaks become paragraphs and web links become real links.
function richText(s) {
  const linkify = x => esc(x).replace(/https:\/\/[^\s<]+/g, u => { const clean = u.replace(/[.,;:!?)]+$/, ''), tail = u.slice(clean.length); return '<a href="' + clean + '" rel="nofollow noopener ugc" target="_blank">' + clean + '</a>' + tail; });
  return String(s || '').replace(/\r/g, '').split(/\n{2,}/).map(b => b.trim()).filter(Boolean).map(b => '<p>' + b.split('\n').map(l => linkify(l.trim())).join('<br>') + '</p>').join('');
}
function productPage(it) {
  const title = seoTitle(it), url = urlOf(it), cat = it.category || 'Other';
  const priced = Number(it.price) > 0, avail = availabilityOf(it);
  const desc = buildDescription(it, false);
  const metaDesc = (title + ' | ' + cat + ' at ' + cfg.brandName + '. ' + (priced ? 'Price \u20B9' + money(it.price) + '.' : 'Ask for the price on WhatsApp.')).slice(0, 158);
  const images = [it.img].concat(Array.isArray(it.additionalImages) ? it.additionalImages : []).filter(isHttps).slice(0, 6);
  const product = {
    '@context': 'https://schema.org', '@type': 'Product', '@id': url + '#product', name: title, url,
    image: images, description: desc, sku: String(it.id), category: cat,
    brand: { '@type': 'Brand', name: it.vendor || cfg.brandName }
  };
  if (priced) product.offers = {
    '@type': 'Offer', url, priceCurrency: cfg.currency, price: Number(it.price).toFixed(2),
    availability: SCHEMA_AVAIL[avail], itemCondition: 'https://schema.org/NewCondition',
    seller: { '@type': 'Organization', name: cfg.brandName }
  };
  const crumbs = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'Home', item: cfg.siteUrl + '/' },
    { '@type': 'ListItem', position: 2, name: cat, item: catUrl(cat, 1) },
    { '@type': 'ListItem', position: 3, name: title, item: url }] };
  const waText = 'Hi, I am interested in "' + title + '" ' + url;
  const wa = 'https://wa.me/' + String(cfg.whatsappNumber).replace(/\D/g, '') + '?text=' + encodeURIComponent(waText);
  const [list, pos] = catIndex.get(it);
  const related = [];
  for (let d = 1; related.length < 8 && d < list.length; d++) { if (list[pos - d]) related.push(list[pos - d]); if (related.length < 8 && list[pos + d]) related.push(list[pos + d]); }
  const tags = tagList(it).slice(0, 10), cols = colorsOf(it), sizes = sizesOf(it);
  const stockLine = avail === 'out_of_stock' ? 'Currently out of stock.' : (avail === 'backorder' ? 'Pre-order: message us for the delivery date.' : 'Order on WhatsApp to confirm size, colour and delivery.');
  const mode = indexMode(it);
  let h = head({ title: title + ' | ' + cfg.brandName, description: metaDesc, canonical: mode.canon, robots: mode.robots, image: images[0], ogType: 'product', gtm: (dirByCode.get(it.vendorCode) || {}).gtm, ld: [product, crumbs] });
  const prevIt = list[pos - 1], nextIt = list[pos + 1];
  const back = `<a href="${esc(catUrl(cat, 1))}" onclick="if(document.referrer&&document.referrer.indexOf(location.host)>-1&&history.length>1){history.back();return false}">&lsaquo; Back</a>`;
  const pn = `<div class="pn">${back}<span class="mid"><a class="${prevIt ? '' : 'dis'}" ${prevIt ? `href="${esc(urlOf(prevIt))}" rel="prev"` : 'aria-disabled="true"'}>&lsaquo; Previous</a><a class="${nextIt ? '' : 'dis'}" ${nextIt ? `href="${esc(urlOf(nextIt))}" rel="next"` : 'aria-disabled="true"'}>Next &rsaquo;</a></span></div>`;
  h += pageTop() + `<div class="wrap"><nav class="crumbs" aria-label="Breadcrumb"><a href="${esc(cfg.siteUrl)}/">Home</a> &rsaquo; <a href="${esc(catUrl(cat, 1))}">${esc(cat)}</a></nav>${pn}${filterChips(cat)}`;
  h += `<div class="prod"><div><div class="ph"${lqStyle(it)}><img src="${esc(mid(images[0]))}" alt="${esc(title)}" width="736" height="981" fetchpriority="high" decoding="async"${fallbackAttr(mid(images[0]), images[0])}></div>`;
  if (images.length > 1) h += '<div class="thumbs">' + images.slice(1).map(u => `<div class="t"><img src="${esc(thumb(u))}" alt="${esc(title)}" width="72" height="96" loading="lazy" decoding="async"${fallbackAttr(thumb(u), u)}></div>`).join('') + '</div>';
  h += `</div><div><h1>${esc(title)}</h1>`;
  h += priced ? `<p class="price">&#8377;${money(it.price)}</p>` : `<p class="price" style="font-size:18px">Price on request</p>`;
  const stockWord = avail === 'out_of_stock' ? 'Out of Stock' : (avail === 'backorder' ? 'Pre-Order' : (it.stock === 'Ask & Order' ? 'Ask & Order' : 'In Stock'));
  h += `<p class="stock ${avail === 'out_of_stock' ? 'no' : (stockWord === 'Ask & Order' ? 'ask' : 'ok')}">${esc(stockWord)}</p>`;
  if (isHttps(it.externalLink)) h += `<p><a class="orig" href="${esc(it.externalLink)}" target="_blank" rel="nofollow noopener">View original listing &#8599;</a></p>`;
  h += `<p class="muted">${esc(stockLine)}</p>`;
  const inf = infoOf(it);
  if (inf.colors.length) h += `<p class="muted">Colours: ${esc(inf.colors.join(', '))}</p>`;
  if (sizes.length) h += `<p class="muted">Sizes: ${esc(sizes.join(', '))}</p>`;
  h += String(it.desc || '').trim() ? '<div class="pdesc">' + richText(it.desc) + '</div>' : `<p>${esc(desc)}</p>`;
  h += `<div class="btns"><a class="btn wa" href="${esc(wa)}" rel="nofollow noopener">Order on WhatsApp</a><a class="btn alt" href="${esc('/#pin=' + encodeURIComponent(it.id) + '&add=1')}" rel="nofollow">Add to Cart</a></div>`;
  if (tags.length) h += '<ul class="tags">' + tags.map(t => `<li>${esc(t)}</li>`).join('') + '</ul>';
  if (Array.isArray(it.variants) && it.variants.length) h += '<h3>' + esc(it.variantLabel || 'Options') + '</h3><ul class="tips">' + it.variants.map(v => `<li><b>${esc(v.n)}</b>${Number(v.p) > 0 ? ': &#8377;' + Number(v.p).toLocaleString('en-IN') : ''}${v.s === 'Out of Stock' ? ' (out of stock)' : ''}</li>`).join('') + '</ul>';
  if (Array.isArray(it.extra) && it.extra.length) h += '<h3>Details</h3><ul class="tips">' + it.extra.slice(0, 12).map(x => `<li><b>${esc(x.l)}:</b> ${esc(x.v)}</li>`).join('') + '</ul>';
  if (inf.good.length) h += '<h3>Good for</h3><ul class="tags">' + inf.good.map(o => `<li>${esc(o)}</li>`).join('') + '</ul>';
  if (inf.style.length) h += '<h3>How to style it</h3><ul class="tips">' + inf.style.map(t => `<li>${esc(t)}</li>`).join('') + '</ul>';
  h += `<p class="muted" style="margin-top:14px">Category: <a href="${esc(catUrl(cat, 1))}">${esc(cat)}</a> &middot; Sold by ${vendorLink(it)}</p></div></div>`;
  if (related.length) h += `<h2>More ${esc(cat)}</h2><div class="grid">` + related.map(r => cardHtml(r, false)).join('') + '</div>';
  h += '</div>' + pageBottom();
  return h;
}

// ---------- category pages + home ----------
function pagerFor(urlFn, page, pages) {
  if (pages < 2) return '';
  const nums = new Set([1, pages, page - 2, page - 1, page, page + 1, page + 2].filter(n => n >= 1 && n <= pages));
  let out = '<nav class="pager" aria-label="Pages">', last = 0;
  [...nums].sort((a, b) => a - b).forEach(n => { if (last && n > last + 1) out += '<span>&hellip;</span>'; out += n === page ? `<span class="on" aria-current="page">${n}</span>` : `<a href="${esc(urlFn(n))}">${n}</a>`; last = n; });
  return out + '</nav>';
}
const pagerHtml = (c, page, pages) => pagerFor(n => catUrl(c, n), page, pages);
function categoryPage(c, list, page, pages) {
  const slice = list.slice((page - 1) * cfg.categoryPageSize, page * cfg.categoryPageSize);
  const url = catUrl(c, page);
  const title = c + (page > 1 ? ' (page ' + page + ')' : '') + ' | ' + cfg.brandName;
  const description = ('Browse ' + list.length + ' ' + c + ' ' + WORD + ' from ' + cfg.brandName + ' - ' + cfg.tagline + '. Order on WhatsApp.').slice(0, 158);
  const ld = [{ '@context': 'https://schema.org', '@type': 'CollectionPage', name: c, url, description,
    mainEntity: { '@type': 'ItemList', itemListElement: slice.map((it, i) => ({ '@type': 'ListItem', position: (page - 1) * cfg.categoryPageSize + i + 1, url: urlOf(it) })) } },
  { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'Home', item: cfg.siteUrl + '/' }, { '@type': 'ListItem', position: 2, name: c, item: catUrl(c, 1) }] }];
  let h = head({ title, description, canonical: url, ld, robots: list.some(x => statusOf(x) === 'ok') ? undefined : 'noindex,follow' });
  h = h.replace('</head>', (page > 1 ? `<link rel="prev" href="${esc(catUrl(c, page - 1))}">` : '') + (page < pages ? `<link rel="next" href="${esc(catUrl(c, page + 1))}">` : '') + '</head>');
  h += pageTop() + `<div class="wrap"><nav class="crumbs"><a href="${esc(cfg.siteUrl)}/">Home</a> &rsaquo; ${esc(c)}</nav>${filterChips(c)}<h1>${esc(c)}</h1><p class="muted">${list.length} ${WORD}. Tap a product for the price and to order on WhatsApp.</p><div class="grid" style="margin-top:14px">`;
  h += slice.map((it, i) => cardHtml(it, i < 2)).join('') + '</div>' + pagerHtml(c, page, pages) + '</div>' + pageBottom();
  return h;
}
// ---------- listing data for shoppers: search, filters and "load more" on /products/ and on every seller page ----------
// The plain HTML pages (what Google reads) keep their numbered pages. On top of that every shopper gets the WHOLE list of products from a small
// data file (listing/all.json, listing/<seller>.json) with search, category, size, colour, price and seller filters. If the file cannot load, the plain page stays.
const PAGE_SIZE = Math.max(12, Number(cfg.categoryPageSize) || 60);
const lpUrl = n => cfg.siteUrl + '/' + LP + '/' + (n > 1 ? 'page/' + n + '/' : '');
const shopItems = items.filter(it => statusOf(it) !== 'duplicate');   // everything a shopper can open (a page that is not offered to Google still works for shoppers)
const shopByVendor = new Map(); for (const it of shopItems) { const k = it.vendorCode || ''; if (!shopByVendor.has(k)) shopByVendor.set(k, []); shopByVendor.get(k).push(it); }
function listingData(arr) {
  const cs = [], ci = new Map(), vs = [], vi = new Map();
  const rows = arr.map(it => {
    const c = it.category || 'Other'; if (!ci.has(c)) { ci.set(c, cs.length); cs.push(c); }
    const k = it.vendorCode || it.vendor || ''; if (!vi.has(k)) { vi.set(k, vs.length); vs.push({ n: it.vendor || cfg.brandName }); }
    const stk = it.stock === 'In Stock' ? 0 : it.stock === 'Out of Stock' ? 1 : 2;   // 0 in stock, 1 out of stock, 2 ask the seller
    return [slugOf.get(it), cleanTitle(it.title), Number(it.price) > 0 ? Number(it.price) : 0, it.img, ci.get(c), vi.get(k), stk, colorsOf(it).slice(0, 6), sizesOf(it).slice(0, 12), tagList(it).slice(0, 6).join(', ')];
  });
  return JSON.stringify({ cats: cs, vens: vs, it: rows });
}
function homePage(page, pages) {
  page = page || 1; pages = pages || 1;
  const url = lpUrl(page);
  const description = (page > 1 ? 'All ' + WORD + ' from ' + cfg.brandName + ', page ' + page + '. Order on WhatsApp.' : cfg.brandName + ' - ' + cfg.tagline + '. Browse sarees, lehengas, suits, kurtis and more, then order on WhatsApp.').slice(0, 158);
  const ld = [{ '@context': 'https://schema.org', '@type': 'WebSite', name: cfg.brandName, url: cfg.siteUrl + '/' },
    { '@context': 'https://schema.org', '@type': 'Organization', name: cfg.brandName, url: cfg.storeUrl + '/' }];
  let h = head({ title: page > 1 ? 'All ' + WORD + ' (page ' + page + ') | ' + cfg.brandName : cfg.brandName + ' | ' + cfg.tagline, description, canonical: url, ld: page > 1 ? [] : ld });
  h = h.replace('</head>', (page > 1 ? `<link rel="prev" href="${esc(lpUrl(page - 1))}">` : '') + (page < pages ? `<link rel="next" href="${esc(lpUrl(page + 1))}">` : '') + '</head>');
  const slice = listed.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  h += pageTop() + '<div class="wrap">';
  if (page === 1) {
    h += `<h1>${esc(cfg.brandName)}: ${esc(cfg.tagline)}</h1><p class="muted">Shop by category</p><ul class="chips">`;
    h += [...cats.entries()].sort((a, b) => b[1].length - a[1].length).map(([c, l]) => `<li><a href="${esc(catUrl(c, 1))}">${esc(c)} (${l.length})</a></li>`).join('');
    h += `</ul><h2>All ${WORD} (${shopItems.length})</h2><div id="lv" data-src="/listing/all.json"></div>`;
  } else {
    h += `<nav class="crumbs"><a href="${esc(cfg.siteUrl)}/">Home</a> &rsaquo; <a href="${esc(lpUrl(1))}">All ${WORD}</a> &rsaquo; Page ${page}</nav><h1>All ${WORD}, page ${page}</h1>`;
  }
  h += '<div id="sp"><div class="grid">' + slice.map((it, i) => cardHtml(it, i < 2)).join('') + '</div>' + pagerFor(lpUrl, page, pages) + '</div>';
  if (page === 1) h += '<script src="/listing.js" defer></script>';
  h += '</div>' + pageBottom();
  return h;
}
const lpPages = Math.max(1, Math.ceil(listed.length / PAGE_SIZE));

// ---------- write everything ----------
fs.mkdirSync(outDir, { recursive: true });
// productPages false: no page per product. A tiny forwarder keeps old and shared links working (it opens the product in the shop).
const forward = it => { const to = '/#pin=' + encodeURIComponent(it.id); return `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=${esc(to)}"><title>${esc(it.title)}</title><script>location.replace('/'+location.search+${JSON.stringify(to.slice(1)).replace(/</g, '\\u003c')})</script><a href="${esc(to)}">${esc(it.title)}</a>`; };
for (const it of items) { write('p/' + slugOf.get(it) + '/index.html', cfg.productPages === false ? forward(it) : productPage(it)); nProductPages++; }
const pageUrls = [cfg.siteUrl + '/', cfg.siteUrl + '/' + LP + '/'];
let nCatPages = 0;
for (const [c, list] of cats) {
  const pages = Math.max(1, Math.ceil(list.length / cfg.categoryPageSize));
  for (let p = 1; p <= pages; p++) {
    write('category/' + catSlugs.get(c) + '/' + (p > 1 ? 'page/' + p + '/' : '') + 'index.html', categoryPage(c, list, p, pages));
    if (list.some(x => statusOf(x) === 'ok')) pageUrls.push(catUrl(c, p)); nCatPages++;
  }
}
write(LP + '/index.html', homePage(1, lpPages));
for (let p = 2; p <= lpPages; p++) { write(LP + '/page/' + p + '/index.html', homePage(p, lpPages)); pageUrls.push(lpUrl(p)); }
write('listing/all.json', listingData(shopItems));
write('listing.js', LISTING_JS); write('vendors.js', VENDORS_JS);
if (LP !== 'designs') write('designs/index.html', `<!doctype html><html lang="en-IN"><head><meta charset="utf-8"><title>Moved</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="${esc(cfg.siteUrl)}/${LP}/"><meta http-equiv="refresh" content="0;url=${esc(cfg.siteUrl)}/${LP}/"><script>location.replace(${JSON.stringify(cfg.siteUrl + '/' + LP + '/')})</script></head><body><a href="${esc(cfg.siteUrl)}/${LP}/">Continue</a></body></html>`);   // old address keeps working
// the front page of shop.* is the REAL shop app (cart, checkout, filters, next/previous), kept in app/index.html of the repo.
// Without that file the plain listing is used instead, so the address never goes blank.
let appHtml = '';
try { appHtml = fs.readFileSync(path.join(repoDir, 'app', 'index.html'), 'utf8'); } catch (e) { /* not uploaded yet */ }
// A vendor's copy shows the vendor's brand and loads only the vendor's own data. Internal code names are left alone.
function rebrand(html) {
  const brand = String(cfg.brandName || '').replace(/["'`<>\\$]/g, '').trim();
  if (!brand || brand === 'ArtistryC') return html;
  const site = cfg.siteUrl.replace(/\/+$/, ''), host = new URL(site).host, store = (cfg.storeUrl || site).replace(/\/+$/, '');
  return [[/https:\/\/artistryc\.github\.io\/shop\//g, site + '/'], [/https:\/\/cdn\.jsdelivr\.net\/gh\/artistryc\/shop@main\//g, site + '/'], [/https:\/\/raw\.githubusercontent\.com\/artistryc\/shop\/main\//g, site + '/'],
    [/https:\/\/shop\.artistryc\.in/g, site], [/shop\.artistryc\.in/g, host], [/https:\/\/artistryc\.in/g, store], [/(['"])artistryc\.github\.io\1/g, "'" + host + "'"], [/(['"])artistryc\.in\1/g, "'" + new URL(store).host + "'"],
    [/\bArtistryC\.in\b/g, brand], [/\bArtistryC\b(?![-_])/g, brand], [/\bARTISTRYC\b(?![-_])/g, brand.toUpperCase()]]
    .reduce((t, [a, b]) => t.replace(a, () => b), html);
}
appHtml = rebrand(appHtml);
if (appHtml) appHtml = appHtml.replace('</head>', () => themeStyle() + '</head>');
if (appHtml && cfg.productPages === false) appHtml = appHtml.replace("SEO_SITE_URL ? SEO_SITE_URL + '/p/' + productSlug({ id: x.id, title: x._rawTitle }) + '/' : ''", "''");
write('index.html', appHtml || homePage(1, lpPages));
console.log(appHtml ? 'Front page: the shop app (app/index.html)' : 'Front page: plain listing (upload app/index.html to switch the shop app on)');

// ---------- your own pages (the "Site Pages" tab of the Sheet) ----------
let sitePages = [];
try { sitePages = JSON.parse(fs.readFileSync(path.join(repoDir, 'platform', 'sitepages.json'), 'utf8')) || []; } catch (e) { /* none published */ }
const TAKEN = /^(p|category|products|platform|app|seo|designs|vendor|vendors|data|assets|shop)$/;
for (const pg of sitePages) {
  if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(pg.slug || '') || TAKEN.test(pg.slug) || pg.slug === LP) { warn('page skipped, address not allowed: ' + pg.slug); continue; }
  const url = cfg.siteUrl + (pg.home ? '/' : '/' + pg.slug + '/');
  let h;
  if (pg.type === 'html') h = String(pg.html || '').replace(/<\/head>/i, () => extraTags() + (cfg.headCode || '') + '</head>').replace(/<\/body>/i, () => (cfg.footerCode || '') + '</body>');
  else h = head({ title: pg.title + ' | ' + cfg.brandName, description: pg.description || pg.title, canonical: url }) + (pg.header === false ? '' : pageTop()) + '<main>' + String(pg.html || '') + '</main>' +
    (pg.footer === false ? (cfg.footerCode || '') + '</body></html>' : pageBottom());
  h = h.replace(/\{\{product:([\w-]+)\}\}/g, (m, id) => { const it = items.find(x => String(x.id) === id); return it ? `<p><a href="${esc(urlOf(it))}">${esc(it.title)}</a></p>` : ''; });
  if (pg.preview) { write(pg.slug + '/index.html', h.replace(/<head([^>]*)>/i, '<head$1><meta name="robots" content="noindex,nofollow">')); continue; }
  if (pg.home) { write('index.html', h); write('shop/index.html', appHtml || homePage(1, lpPages)); pageUrls.push(cfg.siteUrl + '/shop/'); }
  else { write(pg.slug + '/index.html', h); pageUrls.push(url); }
}

// ---------- seller trust pages, policy pages ----------
const fmtMonth = iso => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }); };
const waLink = (num, text) => 'https://wa.me/' + String(num || cfg.whatsappNumber).replace(/\D/g, '').replace(/^(\d{10})$/, '91$1') + (text ? '?text=' + encodeURIComponent(text) : '');
function badgeList(v) {
  const ver = (v.trust || {}).verified || {}, b = [];
  if (ver.approvedSince && fmtMonth(ver.approvedSince)) b.push('Approved ' + cfg.brandName + ' seller since ' + fmtMonth(ver.approvedSince));
  if (ver.businessDetailsOnFile) b.push('Business details on file with ' + cfg.brandName);
  if (ver.gstRegistered) b.push('GST registered');
  if (ver.hasStore) b.push('Has a physical store');
  return b;
}
let nVendorPages = 0;
const vendorPageUrl = (v, n) => vendorUrl(v.vendorCode) + (n > 1 ? 'page/' + n + '/' : '');
function vendorStatic(v) { const mine = listed.filter(it => it.vendorCode === v.vendorCode); return mine.length ? mine : (shopByVendor.get(v.vendorCode) || []); }   // what the plain page lists: pages worth indexing, or all of them when none is yet
function vendorListPage(v, page, pages) {
  const name = v.vendorName, stat = vendorStatic(v).slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  let h = head({ gtm: v.gtm, title: name + ' (page ' + page + ') | Seller on ' + cfg.brandName, description: (WORD_CAP + ' by ' + name + ' on ' + cfg.brandName + ', page ' + page + '.').slice(0, 158), canonical: vendorPageUrl(v, page) });
  h += pageTop() + `<div class="wrap"><nav class="crumbs"><a href="${esc(cfg.siteUrl)}/">Home</a> &rsaquo; <a href="${esc(cfg.siteUrl)}/vendors/">Sellers</a> &rsaquo; <a href="${esc(vendorUrl(v.vendorCode))}">${esc(name)}</a> &rsaquo; Page ${page}</nav><h1>${esc(WORD_CAP)} by ${esc(name)}, page ${page}</h1><div class="grid">`;
  h += stat.map(it => cardHtml(it, false)).join('') + '</div>' + pagerFor(n => vendorPageUrl(v, n), page, pages) + '</div>' + pageBottom();
  return h;
}
function vendorPage(v) {
  const t = v.trust || {}, ver = t.verified || {}, url = vendorUrl(v.vendorCode), name = v.vendorName;
  const mine = listed.filter(it => it.vendorCode === v.vendorCode);
  const badges = badgeList(v);
  const facts = [];
  if (t.foundedYear) facts.push(['In business since', String(t.foundedYear)]);
  if (t.languages && t.languages.length) facts.push(['Languages', t.languages.join(', ')]);
  if (t.returnDays !== null && t.returnDays !== undefined) facts.push(['Returns', t.returnDays > 0 ? t.returnDays + ' days' + (t.returnPolicy ? ': ' + t.returnPolicy : '') : 'No returns' + (t.returnPolicy ? ': ' + t.returnPolicy : '')]);
  else if (t.returnPolicy) facts.push(['Returns', t.returnPolicy]);
  if (t.shippingInfo) facts.push(['Shipping', t.shippingInfo]);
  if (t.deliveryDays) facts.push(['Delivery time', t.deliveryDays]);
  const pay = (t.paymentMethods || []).slice(); if (t.payOnline) pay.unshift('Pay online (UPI / cards)'); if (pay.length) facts.push(['Payment', pay.join(', ')]);
  const locs = v.locations || [];
  const org = { '@context': 'https://schema.org', '@type': 'Organization', '@id': url + '#org', name, url, description: v.description || t.about || undefined, logo: isHttps(v.logoUrl) ? v.logoUrl : undefined,
    foundingDate: t.foundedYear ? String(t.foundedYear) : undefined, sameAs: [t.instagram, t.facebook, t.googleMaps].filter(isHttps), parentOrganization: { '@type': 'Organization', name: cfg.brandName, url: cfg.storeUrl + '/' } };
  if (locs[0]) org.address = { '@type': 'PostalAddress', addressLocality: locs[0].city, addressRegion: locs[0].state, postalCode: locs[0].pincode, addressCountry: 'IN' };
  if (t.returnDays !== null && t.returnDays !== undefined) org.hasMerchantReturnPolicy = t.returnDays > 0
    ? { '@type': 'MerchantReturnPolicy', applicableCountry: 'IN', returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow', merchantReturnDays: t.returnDays }
    : { '@type': 'MerchantReturnPolicy', applicableCountry: 'IN', returnPolicyCategory: 'https://schema.org/MerchantReturnNotPermitted' };
  const crumbs = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: cfg.siteUrl + '/' }, { '@type': 'ListItem', position: 2, name: 'Sellers', item: cfg.siteUrl + '/vendors/' }, { '@type': 'ListItem', position: 3, name, item: url }] };
  const desc = (name + ' on ' + cfg.brandName + ': ' + (t.about || v.description || 'seller profile, return policy, delivery details and products') + '').replace(/\s+/g, ' ').slice(0, 158);
  let h = head({ gtm: v.gtm, title: name + ' | Seller on ' + cfg.brandName, description: desc, canonical: url, image: isHttps(v.logoUrl) ? v.logoUrl : (mine[0] && mine[0].img), ld: [JSON.parse(JSON.stringify(org)), crumbs] });
  h += pageTop() + `<div class="wrap"><nav class="crumbs"><a href="${esc(cfg.siteUrl)}/">Home</a> &rsaquo; <a href="${esc(cfg.siteUrl)}/vendors/">Sellers</a> &rsaquo; ${esc(name)}</nav>`;
  h += `<div style="display:flex;gap:14px;align-items:center">${isHttps(v.logoUrl) ? `<img src="${esc(v.logoUrl)}" alt="${esc(name)} logo" width="72" height="72" style="border-radius:14px;object-fit:cover;background:#f2f2f2" loading="lazy">` : ''}<h1 style="margin:0">${esc(name)}</h1></div>`;
  if (badges.length) h += '<ul class="tags" style="margin-top:12px">' + badges.map(b => `<li style="border-color:#2e9e5b;color:#176b3a">&#10003; ${esc(b)}</li>`).join('') + '</ul><p class="muted" style="font-size:12px">These marks are checked by ' + esc(cfg.brandName) + ' from the seller\'s sign-up. Everything else on this page is written by the seller.</p>';
  if (t.about || v.description) h += `<p>${esc(t.about || v.description)}</p>`;
  if (facts.length) h += '<h2>Seller details</h2><dl style="margin:0">' + facts.map(f => `<div style="display:flex;gap:12px;padding:8px 0;border-bottom:1px solid #eee"><dt style="min-width:130px;font-weight:700">${esc(f[0])}</dt><dd style="margin:0">${esc(f[1])}</dd></div>`).join('') + '</dl>';
  if (locs.length) h += '<h2>Where to find them</h2>' + locs.map(l => `<p style="margin:6px 0"><b>${esc(l.label || 'Store')}</b>: ${esc([l.city, l.state, l.pincode].filter(Boolean).join(', '))}${l.opensForVisits ? ' &middot; open for visits' : ''}${l.pickup ? ' &middot; pickup available' : ''}</p>`).join('');
  h += `<div class="btns"><a class="btn wa" href="${esc(waLink(v.whatsapp, 'Hi ' + name + ', I found you on ' + cfg.brandName + ' ' + url))}" rel="nofollow noopener">Message on WhatsApp</a>${v.website ? `<a class="btn alt" href="${esc(v.website)}" rel="nofollow noopener">Visit their website</a>` : ''}${t.instagram ? `<a class="btn alt" href="${esc(t.instagram)}" rel="nofollow noopener">Instagram</a>` : ''}${t.googleMaps ? `<a class="btn alt" href="${esc(t.googleMaps)}" rel="nofollow noopener">Google Maps</a>` : ''}</div>`;
  const ph = (t.photos || []).filter(isHttps).slice(0, 6); if (ph.length) h += '<h2>Photos from the seller</h2><div class="thumbs">' + ph.map(u => `<div class="t" style="width:120px"><img src="${esc(u)}" alt="${esc(name)} photo" width="120" height="160" loading="lazy" decoding="async"></div>`).join('') + '</div>';
  const allMine = shopByVendor.get(v.vendorCode) || [], stat = vendorStatic(v), vp = Math.max(1, Math.ceil(stat.length / PAGE_SIZE));
  if (allMine.length) h += `<h2>${WORD_CAP} by ${esc(name)} (${allMine.length})</h2><div id="lv" data-vendor="1" data-src="/listing/${esc(vendorSlugs.get(v.vendorCode))}.json"></div><div id="sp"><div class="grid">` + stat.slice(0, PAGE_SIZE).map(it => cardHtml(it, false)).join('') + '</div>' + pagerFor(n => vendorPageUrl(v, n), 1, vp) + '</div><script src="/listing.js" defer></script>';
  h += '</div>' + pageBottom();
  return h;
}
const VTYPE = { manufacturer: 'Manufacturer', wholesaler: 'Wholesaler', retail_store: 'Retail store', online_reseller: 'Online seller', service_provider: 'Service provider' };
function vendorCard(v) {
  const its = shopByVendor.get(v.vendorCode) || [], cc = new Map();
  its.forEach(it => { const c = it.category || 'Other'; cc.set(c, (cc.get(c) || 0) + 1); });
  const cats = [...cc.entries()].sort((a, b) => b[1] - a[1]);
  const loc = (v.locations || [])[0], where = loc ? [loc.city, loc.state].filter(Boolean).join(', ') : '', type = VTYPE[v.vendorType] || '';
  const sub = [type, where].filter(Boolean).join(' \u00B7 ');
  const initials = String(v.vendorName).split(/\s+/).map(w => w.charAt(0)).join('').slice(0, 2).toUpperCase() || '?';
  const hay = [v.vendorName, type, where].concat(cats.map(x => x[0])).join(' ').toLowerCase();
  return `<li class="vc" data-a="${esc(v.vendorName)}" data-n="${esc(hay)}" data-c="${esc(cats.map(x => x[0].toLowerCase().replace(/\|/g, ' ')).join('|'))}" data-p="${its.length}">` +
    `<a class="vh" href="${esc(vendorUrl(v.vendorCode))}"><span class="lg">${isHttps(v.logoUrl) ? `<img src="${esc(v.logoUrl)}" alt="" width="56" height="56" loading="lazy" data-i="${esc(initials)}" onerror="this.parentNode.textContent=this.getAttribute('data-i')">` : esc(initials)}</span><span><b>${esc(v.vendorName)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span></a>` +
    `<div class="vm">${its.length} ${esc(WORD)}</div>` + (cats.length ? '<ul class="tags">' + cats.slice(0, 4).map(x => `<li>${esc(x[0])}</li>`).join('') + '</ul>' : '') + '</li>';
}
function vendorsIndex() {
  const url = cfg.siteUrl + '/vendors/';
  const sorted = DIRECTORY.slice().sort((a, b) => String(a.vendorName).localeCompare(String(b.vendorName)));
  const catVendors = new Map();   // category -> number of sellers that sell it
  sorted.forEach(v => new Set((shopByVendor.get(v.vendorCode) || []).map(it => it.category || 'Other')).forEach(c => catVendors.set(c, (catVendors.get(c) || 0) + 1)));
  const chips = [...catVendors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 24);
  let h = head({ title: 'Sellers on ' + cfg.brandName, description: ('Meet the sellers on ' + cfg.brandName + ': see their return policy, delivery details and ' + WORD + '.').slice(0, 158), canonical: url });
  h += pageTop() + `<div class="wrap"><nav class="crumbs"><a href="${esc(cfg.siteUrl)}/">Home</a> &rsaquo; Sellers</nav><h1>Sellers on ${esc(cfg.brandName)}</h1><p class="muted">Every seller below has signed up and been approved. Open a seller to see their details, policies and ${WORD}.</p>`;
  h += `<div id="vbar" hidden><div class="lvbar"><input id="vq" type="search" placeholder="Search sellers, places or categories" aria-label="Search sellers"><select id="vs" aria-label="Sort sellers"><option value="az">A to Z</option><option value="most">Most ${esc(WORD)}</option></select></div>`;
  h += '<ul class="fchips" id="vcats" aria-label="Filter by category"><li><button type="button" class="on" data-c="">All</button></li>' + chips.map(x => `<li><button type="button" data-c="${esc(x[0].toLowerCase().replace(/\|/g, ' '))}">${esc(x[0])} (${x[1]})</button></li>`).join('') + '</ul><p class="lvcnt" id="vn" role="status"></p></div>';
  h += '<ul class="vgrid" id="vl">' + sorted.map(vendorCard).join('') + '</ul><p class="muted" id="vnone" hidden>No sellers match. Try a different word or category.</p></div><script src="/vendors.js" defer></script>' + pageBottom();
  return h;
}
if (DIRECTORY.length) {
  DIRECTORY.forEach(v => {
    const slug = vendorSlugs.get(v.vendorCode);
    write('vendor/' + slug + '/index.html', vendorPage(v)); pageUrls.push(vendorUrl(v.vendorCode)); nVendorPages++;
    write('listing/' + slug + '.json', listingData(shopByVendor.get(v.vendorCode) || []));
    const vp = Math.max(1, Math.ceil(vendorStatic(v).length / PAGE_SIZE));
    for (let p = 2; p <= vp; p++) { write('vendor/' + slug + '/page/' + p + '/index.html', vendorListPage(v, p, vp)); pageUrls.push(vendorPageUrl(v, p)); }
  });
  write('vendors/index.html', vendorsIndex()); pageUrls.push(cfg.siteUrl + '/vendors/');
}

// policy pages: only published when the owner confirms they have read and approved the wording (legal.reviewedByOwner = true)
const L = cfg.legal;
let nPolicyPages = 0;
function policyPage(slug, title, body) {
  const url = cfg.siteUrl + '/' + slug + '/';
  let h = head({ title: title + ' | ' + cfg.brandName, description: (title + ' of ' + cfg.brandName).slice(0, 158), canonical: url });
  h += pageTop() + `<div class="wrap" style="max-width:760px"><nav class="crumbs"><a href="${esc(cfg.siteUrl)}/">Home</a> &rsaquo; ${esc(title)}</nav><h1>${esc(title)}</h1>${body}<p class="muted" style="margin-top:28px">Last updated ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' })}.</p></div>` + pageBottom();
  write(slug + '/index.html', h); pageUrls.push(url); nPolicyPages++;
}
const P = t => '<p>' + esc(t) + '</p>';
const UL = a => '<ul>' + a.map(x => '<li>' + esc(x) + '</li>').join('') + '</ul>';
const contactBlock = () => `<p><b>${esc(L.legalName)}</b><br>${esc(L.address)}<br>Email: <a href="mailto:${esc(L.email)}">${esc(L.email)}</a>${L.phone ? '<br>Phone / WhatsApp: ' + esc(L.phone) : ''}</p>`;
const griev = () => `<h2>Grievance officer</h2><p>${esc(L.grievanceOfficerName)}<br>Email: <a href="mailto:${esc(L.grievanceOfficerEmail)}">${esc(L.grievanceOfficerEmail)}</a>${L.grievanceOfficerPhone ? '<br>Phone: ' + esc(L.grievanceOfficerPhone) : ''}<br>We acknowledge complaints within 48 hours and aim to resolve them within ${esc(L.responseDays || 7)} days.</p>`;
if (policyEnabled) {
  policyPage('privacy', 'Privacy policy', `<p>This policy explains what personal information ${esc(cfg.brandName)} collects, why, and the choices you have. It is a plain-language summary; ${esc(L.legalName)} is responsible for your information.</p>
<h2>What we collect</h2>${UL(['When you order: your name, mobile number, delivery address and, if you give it, your email. We use it to process and deliver your order, to send the invoice and to contact you about it.', 'When you browse and say yes to analytics: anonymous information about how the site is used (pages and products viewed, whether an order was started). It does not include your name, phone number, address or email.', 'When you message us on WhatsApp: whatever you choose to send.'])}
<h2>How you reached us</h2><p>We save on your device the website or advertisement that brought you here (first and latest visit). If you order online, it is stored with your order so we can measure our marketing.</p>
<h2>Where it is processed</h2><p>We use service providers such as Google and our website host, which may process information outside India.</p>
<h2>Cookies and advertising</h2><p>With your permission we use Google Analytics to understand how the site is used, and Google AdSense to show ads. You choose when the notice first appears. Declining analytics means we do not load it. You can change your choice any time by clearing this site's data in your browser, and you can ask us to withdraw consent below.</p>
<h2>Who we share it with</h2>${UL(['The seller you order from, so they can pack and deliver your order.', 'If the seller resells another seller\'s product, the supplier who ships it receives your name, mobile number and delivery address.', 'Couriers and payment providers (for example Razorpay) only as needed to deliver and to take payment. We never see or store your card or UPI PIN details.', 'Authorities when the law requires it.'])}${P('We do not sell your personal information.')}
<h2>How long we keep it</h2><p>Invoices and order records are kept for as long as tax and accounting law requires. Anonymous analytics are deleted after about 45 days, with only totals kept. Other information is deleted when you ask us to, unless the law says we must keep it.</p>
<h2>Your rights</h2><p>You can ask us to show you what we hold about you, correct it, delete it, or stop using it. Use the <a href="${esc(cfg.siteUrl)}/privacy-request/">privacy request form</a> or write to us. We reply within ${esc(L.responseDays || 7)} days.</p>${griev()}<h2>Contact</h2>${contactBlock()}`);
  policyPage('privacy-vendors', 'Privacy policy for sellers', `<p>This policy is for sellers and vendors who register with or use ${esc(cfg.brandName)}. ${esc(L.legalName)} is responsible for your information.</p>
<h2>What we collect</h2>${UL(['Account: business name, your name, email, mobile number and sign-in records.', 'Business and verification: address, and where you provide them GSTIN, PAN and bank or UPI details.', 'Store: products, stock, prices, orders, invoices and settings, including keys you save for payment or other services.'])}
<h2>Why we use it</h2>${UL(['To open and run your account and store, list your products, pass you orders, raise invoices and fees, prevent misuse, help you and meet legal duties.'])}
<h2>What others can see</h2>${P('Your shop name, shop page details, contact details you choose to show and your listed products are public, and catalogue data is published to public website files. Online resellers may list your products. Customer and order details are not published.')}
<h2>Who we share it with</h2>${UL(['Customers, as needed for their orders and as the law requires of a seller.', 'Service providers such as Google, GitHub or another website host, and payment providers. Some may process data outside India.', 'Authorities when the law requires it.'])}
<h2>Your duty to shoppers</h2>${P('Use customer details only to complete their orders and support them. Do not sell them or add them to marketing lists without their permission.')}
<h2>Keeping and removing</h2>${P('We keep records as long as your account is open and as tax and accounting law requires. You can ask to see, correct or delete your information, or close your account. We reply within ' + (L.responseDays || 7) + ' days.')}
<p><a href="${esc(cfg.siteUrl)}/privacy-request/">Privacy request form</a></p>${griev()}<h2>Contact</h2>${contactBlock()}`);
  policyPage('terms', 'Terms of use', `<p>These terms apply when you use ${esc(cfg.storeUrl)} and ${esc(cfg.siteUrl)}, operated by ${esc(L.legalName)}.</p><h2>Who sells what</h2>${P(cfg.brandName + ' lists ' + WORD + ' from independent sellers. Each product page and seller page shows who the seller is. Prices, availability, delivery time and return terms are set by the seller and shown on the seller page.')}
<h2>Orders</h2>${UL(['You place an order by paying online or by confirming it with the seller on WhatsApp. An order is accepted when the seller confirms it.', 'Photos are taken by the seller. Colours can look slightly different on different screens.', 'Check size and delivery time with the seller before you pay.'])}
<h2>Using the site</h2>${P('Do not misuse the site, try to break it, or copy it in bulk. Product photos and descriptions belong to the sellers and to ' + cfg.brandName + '.')}<h2>Complaints</h2>${P('Write to the grievance officer below.')}${griev()}<h2>Contact</h2>${contactBlock()}`);
  policyPage('returns', 'Returns and refunds', `${P('Every seller sets their own return window. You will find it on the seller page and in the seller details of each design. If a seller shows "No returns", the item cannot be returned unless it arrives damaged or is not what was described.')}${L.returnsNote ? P(L.returnsNote) : ''}
<h2>If something is wrong with your order</h2>${P('Message the seller on WhatsApp with clear photos as soon as you receive the parcel. If you cannot reach the seller, write to us and we will help.')}<h2>Refunds</h2>${P('Refunds for online payments go back to the original payment method once the seller approves the return.')}${griev()}`);
  policyPage('shipping', 'Shipping and delivery', `${P('Each seller ships their own orders. Dispatch time, delivery time and any shipping details are shown on the seller page and on each design.')}${L.shippingNote ? P(L.shippingNote) : ''}${P('When you order online, the price you pay is the listed price and delivery is included. When you order on WhatsApp, the seller confirms delivery cost and time before you pay.')}`);
  policyPage('contact', 'Contact us', `${contactBlock()}${griev()}`);
  const turn = cfg.turnstileSiteKey ? `<div class="cf-turnstile" data-sitekey="${esc(cfg.turnstileSiteKey)}"></div><script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>` : '';
  const api = cfg.platformApiUrl ? JSON.stringify(cfg.platformApiUrl) : 'null';
  policyPage('privacy-request', 'Privacy request', `${P('Use this form to ask us to show you your information, correct it, delete it, or stop using it. We reply within ' + (L.responseDays || 7) + ' days.')}
<form id="pr" style="display:grid;gap:12px;max-width:480px"><label>What would you like?<select name="kind" style="width:100%;padding:10px;font-size:16px"><option value="access">Show me what you hold about me</option><option value="correct">Correct my information</option><option value="delete">Delete my information</option><option value="withdraw_consent">Withdraw my consent</option></select></label>
<label>Your email or 10-digit mobile number<input name="contact" required style="width:100%;padding:10px;font-size:16px"></label><label>Anything we should know (optional)<textarea name="details" maxlength="1000" style="width:100%;padding:10px;font-size:16px;min-height:90px"></textarea></label>
<input name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">${turn}<button class="btn alt" type="submit">Send request</button><p id="prm" class="muted" role="status"></p></form>
<script>(function(){var API=${api},f=document.getElementById('pr'),m=document.getElementById('prm');f.onsubmit=function(e){e.preventDefault();if(f.website.value)return;if(!API){m.textContent='This form is not switched on yet. Please email us instead.';return}
var tok=f.querySelector('[name="cf-turnstile-response"]');m.textContent='Sending...';fetch(API,{method:'POST',body:JSON.stringify({route:'privacyRequest',payload:{kind:f.kind.value,contact:f.contact.value,details:f.details.value,captchaToken:tok?tok.value:''}})}).then(function(r){return r.json()}).then(function(r){m.textContent=r.ok?r.data.message:(r.error&&r.error.message)||'Something went wrong.';if(r.ok)f.reset()}).catch(function(){m.textContent='Could not send. Please email us instead.'})}})();</script>`);
}

// sitemaps
const today = new Date().toISOString().slice(0, 10);
const sm = (ns, rows) => '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"' + (ns ? ' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"' : '') + '>\n' + rows.join('\n') + '\n</urlset>\n';
const chunks = [];
for (let i = 0; i < listed.length; i += cfg.sitemapChunk) chunks.push(listed.slice(i, i + cfg.sitemapChunk));
if (cfg.productPages === false) chunks.length = 0;   // forwarders are not listed for search engines
chunks.forEach((chunk, i) => write('sitemap-products-' + (i + 1) + '.xml', sm(true, chunk.map(it =>
  `<url><loc>${xesc(urlOf(it))}</loc>${lastmodOf(it) ? '<lastmod>' + lastmodOf(it) + '</lastmod>' : ''}<image:image><image:loc>${xesc(it.img)}</image:loc><image:title>${xesc(seoTitle(it))}</image:title></image:image></url>`))));
write('sitemap-pages.xml', sm(false, pageUrls.map(u => `<url><loc>${xesc(u)}</loc><lastmod>${today}</lastmod></url>`)));
write('sitemap.xml', '<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
  ['sitemap-pages.xml'].concat(chunks.map((_, i) => 'sitemap-products-' + (i + 1) + '.xml')).map(f => `<sitemap><loc>${xesc(cfg.siteUrl + '/' + f)}</loc><lastmod>${today}</lastmod></sitemap>`).join('\n') + '\n</sitemapindex>\n');
write('robots.txt', 'User-agent: *\nAllow: /\n\nSitemap: ' + cfg.siteUrl + '/sitemap.xml\n');
try { write('CNAME', new URL(cfg.siteUrl).hostname + '\n'); } catch (e) { /* not a valid address: skip */ }

// Google Merchant Center feed (only products with a real price: Google refuses products without one)
const feedItems = [], skipped = { noPrice: 0, badImage: 0 };
for (const it of items) {
  if (statusOf(it) === 'duplicate') continue;   // the same product is already in the feed once
  if (!(Number(it.price) > 0)) { skipped.noPrice++; continue; }
  if (typeOfItem(it) && typeOfItem(it).shopping === false) continue;   // for example services: not sold through Shopping / Meta catalogues
  feedItems.push(it);
}
const feedRow = it => {
  const t = seoTitle(it), imgs = (Array.isArray(it.additionalImages) ? it.additionalImages : []).filter(isHttps).slice(0, 10);
  const cols = colorsOf(it), sizes = sizesOf(it);
  return '<item>' +
    `<g:id>${xesc(String(it.id).slice(0, 50))}</g:id><g:title>${xesc(t)}</g:title><g:description>${xesc(buildDescription(it, true))}</g:description>` +
    `<g:link>${xesc(urlOf(it))}</g:link><g:image_link>${xesc(it.img)}</g:image_link>` + imgs.map(u => `<g:additional_image_link>${xesc(u)}</g:additional_image_link>`).join('') +
    `<g:availability>${availabilityOf(it)}</g:availability><g:price>${Number(it.price).toFixed(2)} ${xesc(cfg.currency)}</g:price>` +
    `<g:brand>${xesc(it.vendor || cfg.brandName)}</g:brand><g:condition>new</g:condition><g:identifier_exists>no</g:identifier_exists>` +
    `<g:google_product_category>${xesc(googleCategory(it))}</g:google_product_category><g:product_type>${xesc(it.category || 'Other')}</g:product_type>` +
    (typeOfItem(it) && typeOfItem(it).analysis === 'none' ? '' : `<g:gender>${genderOf(it)}</g:gender><g:age_group>${ageOf(it)}</g:age_group>`) +
    (cols.length ? `<g:color>${xesc(cols.slice(0, 3).join('/'))}</g:color>` : '') + (sizes.length ? `<g:size>${xesc(sizes[0])}</g:size>` : '') +
    '</item>';
};
write('merchant-feed.xml', '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel>\n' +
  `<title>${xesc(cfg.brandName)}</title><link>${xesc(cfg.storeUrl)}</link><description>${xesc(cfg.tagline)}</description>\n` +
  feedItems.map(feedRow).join('\n') + '\n</channel></rss>\n');


// Reusable feeds for other channels (same products, same clean titles/descriptions/prices as the Google feed)
const csvCell = v => { v = String(v == null ? '' : v).replace(/\r?\n/g, ' '); return /[",]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
const tsvCell = v => String(v == null ? '' : v).replace(/[\t\r\n]+/g, ' ').trim();
const META_AVAIL = { in_stock: 'in stock', out_of_stock: 'out of stock', backorder: 'available for order' };
const rowsFor = it => { const cols = colorsOf(it), sizes = sizesOf(it); return { id: String(it.id).slice(0, 100), title: seoTitle(it).slice(0, 150), description: buildDescription(it, true), link: urlOf(it), image_link: it.img, price: Number(it.price).toFixed(2) + ' ' + cfg.currency, brand: it.vendor || cfg.brandName,
  condition: 'new', category: googleCategory(it), product_type: it.category || 'Other', color: cols.slice(0, 3).join('/'), size: sizes[0] || '', gender: genderOf(it), age_group: ageOf(it), avail: availabilityOf(it) }; };
const metaHead = ['id', 'title', 'description', 'availability', 'condition', 'price', 'link', 'image_link', 'brand', 'google_product_category', 'product_type', 'color', 'gender', 'age_group', 'size'];
write('feeds/meta-catalog.csv', '\uFEFF' + metaHead.join(',') + '\n' + feedItems.map(it => { const r = rowsFor(it); return [r.id, r.title, r.description, META_AVAIL[r.avail] || 'in stock', r.condition, r.price, r.link, r.image_link, r.brand, r.category, r.product_type, r.color, r.gender, r.age_group, r.size].map(csvCell).join(','); }).join('\n') + '\n');
const pinHead = ['id', 'title', 'description', 'link', 'image_link', 'price', 'availability', 'google_product_category', 'product_type', 'brand', 'color', 'gender', 'age_group', 'condition'];
write('feeds/pinterest.tsv', pinHead.join('\t') + '\n' + feedItems.map(it => { const r = rowsFor(it); return [r.id, r.title, r.description, r.link, r.image_link, r.price, r.avail === 'out_of_stock' ? 'out of stock' : 'in stock', r.category, r.product_type, r.brand, r.color, r.gender, r.age_group, r.condition].map(tsvCell).join('\t'); }).join('\n') + '\n');

// the store's fast first screen (newest products, exactly in the store's own order)
// Lean catalog for the shop grid: no long text, extra photos or tips. The full details of one product load only when it is opened (p/<slug>/d.json).
{
  const HEAVY = ['additionalImages', 'shopperTip', 'externalLink']; let nd = 0;
  const lite = items.map(it => {
    if (cfg.productPages === false) return it;
    const o = Object.assign({}, it), d = {};
    for (const k of HEAVY) { const v = o[k]; if (Array.isArray(v) ? v.length : String(v || '').trim()) d[k] = v; delete o[k]; }
    const full = String(o.desc || ''); if (full.length > 140) { d.desc = full; o.desc = full.slice(0, 140).replace(/\s+\S*$/, '') + '\u2026'; }
    if (Object.keys(d).length) { o._d = 1; write('p/' + slugOf.get(it) + '/d.json', JSON.stringify(d)); nd++; }
    return o;
  });
  const liteJson = JSON.stringify(lite); write('catalog-lite.json', liteJson);
  console.log('Lean catalog: ' + lite.length + ' products, ' + nd + ' detail files, ' + Math.round(liteJson.length / 1024) + ' KB (full list ' + Math.round(JSON.stringify(items).length / 1024) + ' KB)');
}
write('products-first.json', JSON.stringify(items.slice(0, cfg.firstPageCount).map(it => (ENR[it.id] && ENR[it.id].lq) ? Object.assign({}, it, { lq: ENR[it.id].lq }) : it)));
const lqAll = {}; for (const it of items) if (ENR[it.id] && ENR[it.id].lq) lqAll[it.id] = ENR[it.id].lq;
write('lqip.json', JSON.stringify(lqAll));   // tiny colour mosaics: the store draws an SVG placeholder from these while the real photo loads
try { fs.copyFileSync(path.join(repoDir, 'seo', 'embed.js'), path.join(outDir, 'embed.js')); } catch (e) { /* optional file */ }
// data for embed.js (the "put the shop on any website" script): newest designs per seller, plus the whole marketplace
const embedItems = list => list.slice(0, 24).map(it => ({ t: seoTitle(it), u: urlOf(it), i: thumb(it.img), p: Number(it.price) > 0 ? Number(it.price) : 0 }));
write('embed/all.json', JSON.stringify({ name: cfg.brandName, url: cfg.storeUrl + '/', wa: cfg.whatsappNumber, badges: [], items: embedItems(listed) }));
for (const v of DIRECTORY) if (/^[A-Za-z0-9-]{1,20}$/.test(v.vendorCode)) write('embed/' + v.vendorCode + '.json', JSON.stringify({ name: v.vendorName, url: vendorUrl(v.vendorCode), wa: v.whatsapp ? '91' + String(v.whatsapp).replace(/\D/g, '').slice(-10) : '', badges: badgeList(v), items: embedItems(listed.filter(it => it.vendorCode === v.vendorCode)) }));

// report
const cleaned = items.filter(it => cleanTitle(it.title) !== String(it.title).trim()).length;
// ---------- deleted products: old page becomes a redirect to the seller's page (or the main shop) ----------
// The last build's list of pages is read from the live site, so nothing needs saving in the repo. A product removed from the sheet or dashboard
// is no longer built (so its page is gone from GitHub Pages); this writes a small redirect page at its old address instead of a dead link.
{
  const nowIdx = {}; items.forEach(it => { nowIdx[it.id] = { p: '/p/' + slugOf.get(it) + '/', v: it.vendorCode || '' }; });
  let prev = {};
  try {
    const r = await fetch(cfg.siteUrl + '/page-index.json', { signal: AbortSignal.timeout(15000) });
    if (r.ok) { const j = await r.json(); if (j && typeof j === 'object') prev = j.pages || {}; }
  } catch (e) { /* first build, or site not reachable: nothing to redirect yet */ }
  const keep = {}; let nRedirects = 0;
  const safePath = x => /^\/p\/[a-z0-9-]+\/$/.test(String(x || ''));
  const live = new Set(Object.values(nowIdx).map(x => x.p));
  for (const [id, old] of Object.entries(prev)) {
    if (nowIdx[id] || !old || !safePath(old.p) || live.has(old.p)) continue;
    const target = (old.v && vendorSlugs.has(old.v)) ? vendorUrl(old.v) : cfg.siteUrl + '/';
    keep[id] = old;
    write(old.p.slice(1) + 'index.html', `<!doctype html><html lang="en-IN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>This design has moved</title><meta name="robots" content="noindex,follow"><link rel="canonical" href="${esc(target)}"><meta http-equiv="refresh" content="0;url=${esc(target)}"><script>location.replace(${JSON.stringify(target)})</script></head><body>${gtmBody()}<p>This design is no longer available. <a href="${esc(target)}">Continue shopping</a></p></body></html>`);
    nRedirects++;
  }
  write('page-index.json', JSON.stringify({ updated: new Date().toISOString(), pages: Object.assign({}, keep, nowIdx) }));
  console.log('Redirect pages for deleted products: ' + nRedirects);
}

const lines = [
  'ArtistryC Google pages: build report (' + new Date().toISOString() + ')',
  '',
  'Products read:                       ' + raw.length,
  'Product pages built:                 ' + nProductPages,
  'Category pages built:                ' + nCatPages,
  'Pages listed in the sitemaps:        ' + (nProductPages + pageUrls.length),
  'Quality gate:                        ' + (gateOn ? 'ON' : 'OFF (seoGate is false)'),
  '  product pages offered to Google:   ' + listed.length + '   (in the sitemaps)',
  '  duplicate pages (point to the kept one): ' + [...GATE.values()].filter(g => g.status === 'duplicate').length + ' in ' + DUP_GROUPS.length + ' groups   <- see seo-duplicates.txt; delete the extra rows in the Sheet',
  '  no price (noindex until priced):   ' + [...GATE.values()].filter(g => g.status === 'no-price').length,
  '  no real description (noindex):     ' + [...GATE.values()].filter(g => g.status === 'thin').length + '   <- write a description of ' + MINDESC + '+ characters, or a Shopper\'s Tip',
  'In the Google Shopping feed:         ' + feedItems.length,
  'NOT in the Shopping feed (no price): ' + skipped.noPrice + '   <- add a price in your sheet and they join the feed automatically',
  'Titles tidied (hashtags/dates out):  ' + cleaned,
  'Listing pages with search and filters: /' + LP + '/ and each seller page, from listing/all.json (' + shopItems.length + ' products) and listing/<seller>.json\n' +
  '  plain numbered pages (for Google):  ' + lpPages + ' for /' + LP + '/ (' + PAGE_SIZE + ' per page)\n' +
  'Seller trust pages built:            ' + nVendorPages + (DIRECTORY.length ? '' : '   <- none yet (platform/directory.json not found)'),
  'Photo analysis available for:        ' + items.filter(it => ENR[it.id]).length + ' of ' + items.length + ' products' + (Object.keys(ENR).length ? '' : '   <- run "Analyse product photos" in GitHub Actions'),
  'Policy pages (privacy, terms, ...):  ' + (policyEnabled ? nPolicyPages + ' published' : 'NOT published. ' + (cfg.legal.reviewedByOwner === true ? 'Fill in: ' + legalMissing.join(', ') : 'Fill in legal details in seo/site.config.json and set "reviewedByOwner": true after you have read them')),
  'Other channel feeds:                 feeds/meta-catalog.csv, feeds/pinterest.tsv (' + feedItems.length + ' products each)',
  'Shopping availability used for "Ask & Order" products: ' + cfg.askAndOrderAvailability,
  ''
].concat(report.length ? ['Warnings:'].concat(report.map(r => ' - ' + r)) : ['No warnings.']);
write('seo-duplicates.txt', 'Duplicate products found by the quality gate (' + DUP_GROUPS.length + ' groups). The first line of each group is the one kept; the others point to it.\nTo clean up: in your master Sheet keep the first Product ID of each group and delete or hide the rest.\n\n' + DUP_GROUPS.map(g => g.map((x, i) => (i ? '   duplicate of kept: ' : 'KEEP  ') + x.id + '  |  ' + cleanTitle(x.title) + '  |  Rs ' + (Number(x.price) || 0)).join('\n')).join('\n\n') + '\n');
write('seo-report.txt', lines.join('\n') + '\n');
console.log(lines.join('\n'));
