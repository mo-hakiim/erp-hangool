// Demo data for the Marketing portal (test project only). Safe to re-run: each item is skipped once it exists.
// Everything is done through Supabase signed in as marketing@hangooldevelopment.com (password DEMO_STAFF_PASSWORD
// in .env.local), so Row Level Security and storage rules apply exactly as in the app.
//   * 3 published real estate listings with photos (in the public "website" bucket);
//   * 6 leads from different sources (website, WhatsApp, Facebook, TikTok, walk-in, referral), two linked to listings;
//   * 3 published website projects with cover photos, 2 gallery photos, 1 YouTube video and 1 news article.
// Run node scripts/create-demo-staff.mjs first.
//
//   node scripts/create-demo-marketing.mjs
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { loadEnv } from "./db.mjs";

loadEnv();
const password = process.env.DEMO_STAFF_PASSWORD;
if (!password) { console.error("Set DEMO_STAFF_PASSWORD in .env.local"); process.exit(1); }

const sb = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_ANON_KEY, { auth: { persistSession: false } });
const login = await sb.auth.signInWithPassword({ email: "marketing@hangooldevelopment.com", password });
if (login.error) throw new Error(`marketing@ sign-in failed: ${login.error.message} (run node scripts/create-demo-staff.mjs)`);
const ok = (res, what) => { if (res.error) throw new Error(`${what}: ${res.error.message}`); return res.data; };

const assets = join(dirname(fileURLToPath(import.meta.url)), "demo-assets");
const photoCache = {};
/** Upload a demo photo once per folder and return its public address. */
async function photo(folder, file) {
  const key = `${folder}/${file}`;
  if (photoCache[key]) return photoCache[key];
  const path = `${folder}/demo-${file}`;
  const up = await sb.storage.from("website").upload(path, readFileSync(join(assets, file)), { contentType: "image/webp", upsert: true });
  if (up.error) throw new Error(`upload ${path}: ${up.error.message}`);
  return (photoCache[key] = sb.storage.from("website").getPublicUrl(path).data.publicUrl);
}

// ---------------------------------------------------------------- listings
const listings = [
  { title: "4-bedroom villa — Masalaha (demo)", property_type: "villa", listing_type: "sale", location: "Masalaha, Hargeisa", price: 135000,
    size_sqm: 420, bedrooms: 4, bathrooms: 3, status: "available", description: "Two-storey villa with garden, parking for two cars and a rooftop terrace.", img: "site-photo-1.webp" },
  { title: "2-bedroom apartment — Jigjiga Yar (demo)", property_type: "apartment", listing_type: "rent", location: "Jigjiga Yar, Hargeisa", rent_amount: 450,
    size_sqm: 95, bedrooms: 2, bathrooms: 1, status: "available", description: "Second-floor apartment with water tank and backup power.", img: "site-photo-2.webp" },
  { title: "Corner plot 20×20 — New Hargeisa (demo)", property_type: "land", listing_type: "sale", location: "New Hargeisa", price: 32000,
    size_sqm: 400, status: "reserved", description: "Corner plot on a tarmac road, title deed ready.", img: "site-photo-1.webp" },
];
const listingIds = {};
for (const l of listings) {
  const found = ok(await sb.from("properties").select("id").eq("title", l.title).maybeSingle(), "find listing");
  if (found) { listingIds[l.title] = found.id; continue; }
  const { img, ...row } = l;
  const r = ok(await sb.from("properties").insert({ ...row, published: true, photo_urls: [await photo("listings", img)] }).select("id").single(), "add listing");
  listingIds[l.title] = r.id;
  console.log(`listing: ${l.title}`);
}

// ---------------------------------------------------------------- leads
const day = (n) => new Date(Date.now() - n * 864e5).toISOString();
const leads = [
  { name: "Cabdiraxmaan Maxamed (demo)", phone: "+252 63 420 1001", source: "website", status: "new", interest: "property_buy",
    message: "Is the Masalaha villa still available? I would like to visit this week.", property: listings[0].title, created_at: day(1) },
  { name: "Sahra Cumar (demo)", phone: "+252 63 420 1002", source: "whatsapp", status: "contacted", interest: "construction", budget: 70000,
    message: "Wants a 3-bedroom house on her plot in Ga'an Libah.", notes: "Sent price list on WhatsApp.", created_at: day(3) },
  { name: "Yuusuf Ismaaciil (demo)", phone: "+252 63 420 1003", source: "facebook", status: "visiting", interest: "property_rent",
    message: "Saw the apartment ad on Facebook.", property: listings[1].title, notes: "Viewing booked for Saturday 10:00.", created_at: day(5) },
  { name: "Nimco Xasan (demo)", phone: "+252 63 420 1004", source: "tiktok", status: "new", interest: "construction",
    message: "Liked the villa video on TikTok — how much for a similar house?", created_at: day(2) },
  { name: "Maxamuud Jaamac (demo)", phone: "+252 63 420 1005", source: "walk_in", status: "signed", interest: "construction", budget: 110000,
    message: "Commercial building, ground floor shops.", notes: "Contract signed — ready to become a client.", created_at: day(12) },
  { name: "Ifrah Cali (demo)", phone: "+252 63 420 1006", source: "referral", status: "lost", interest: "property_buy", budget: 25000,
    message: "Looking for land under $25k.", lost_reason: "Budget too low for the plots we have", created_at: day(20) },
];
for (const l of leads) {
  const found = ok(await sb.from("leads").select("id").eq("phone", l.phone).maybeSingle(), "find lead");
  if (found) continue;
  const { property, ...row } = l;
  ok(await sb.from("leads").insert({ ...row, property_id: property ? listingIds[property] : null }), "add lead");
  console.log(`lead: ${l.name} (${l.source})`);
}

// ---------------------------------------------------------------- website content
const projects = [
  { slug: "demo-masalaha-family-villa", title: "Family villa — Masalaha", location: "Masalaha, Hargeisa", category: "Villa", year: 2025, sort_order: 1,
    summary: "A two-storey family villa delivered in 11 months.", body: "Reinforced concrete frame, block walls, full finishing and landscaping.", img: "site-photo-1.webp" },
  { slug: "demo-jigjiga-yar-apartments", title: "Apartment block — Jigjiga Yar", location: "Jigjiga Yar, Hargeisa", category: "Apartments", year: 2026, sort_order: 2,
    summary: "Twelve apartments over four floors with shops below.", body: "Design, build and handover of a mixed-use block.", img: "site-photo-2.webp" },
  { slug: "demo-boundary-wall-and-gate", title: "Compound wall and gate — New Hargeisa", location: "New Hargeisa", category: "Civil works", year: 2026, sort_order: 3,
    summary: "320 m of boundary wall with a steel gate.", body: "Foundations, block wall, plaster and paint in six weeks.", img: "site-photo-1.webp" },
];
const projectIds = [];
for (const p of projects) {
  const found = ok(await sb.from("web_projects").select("id").eq("slug", p.slug).maybeSingle(), "find project");
  if (found) { projectIds.push(found.id); continue; }
  const { img, ...row } = p;
  const r = ok(await sb.from("web_projects").insert({ ...row, cover_url: await photo("projects", img), published: true }).select("id").single(), "add project");
  projectIds.push(r.id);
  console.log(`website project: ${p.title}`);
}

if (!ok(await sb.from("web_gallery").select("id").like("title", "%(demo)").limit(1), "find gallery").length) {
  for (const [i, img] of ["site-photo-1.webp", "site-photo-2.webp"].entries()) {
    ok(await sb.from("web_gallery").insert({ title: `Site progress ${i + 1} (demo)`, photo_url: await photo("gallery", img), web_project_id: projectIds[i], sort_order: i, published: true }), "add photo");
  }
  console.log("gallery: 2 photos");
}
if (!ok(await sb.from("web_videos").select("id").like("title", "%(demo)").limit(1), "find video").length) {
  ok(await sb.from("web_videos").insert({ title: "Villa walkthrough (demo)", youtube_url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ", description: "Replace with Hangool's own video.", published: true }), "add video");
  console.log("video: 1");
}
if (!ok(await sb.from("web_news").select("id").eq("slug", "demo-new-office-opening").maybeSingle(), "find news")) {
  ok(await sb.from("web_news").insert({ slug: "demo-new-office-opening", title: "Hangool opens a new sales office (demo)", summary: "Visit us to see our listings and plans.",
    body: "Our new sales office in central Hargeisa is open Saturday to Thursday.", cover_url: await photo("news", "site-photo-2.webp"), published: true }), "add news");
  console.log("news: 1");
}

console.log("Marketing demo data ready.");
await sb.auth.signOut();
