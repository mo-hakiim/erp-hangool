// Marketing portal data: leads, real estate listings and website content (migration 1200).
// The database enforces every rule; these helpers only load and shape rows.
import { supabase } from "@/lib/supabase";
import type { AuthContextValue } from "@/auth/AuthProvider";
import { must } from "@/owner/useQuery";
import { compressImage, safeName } from "@/owner/projectAdmin";

export const LEAD_SOURCES = ["website", "whatsapp", "facebook", "tiktok", "walk_in", "referral", "phone", "other"] as const;
export const LEAD_STATUSES = ["new", "contacted", "visiting", "signed", "lost"] as const;
export const LEAD_INTERESTS = ["construction", "property_buy", "property_rent", "other"] as const;
export const PROPERTY_TYPES = ["house", "villa", "apartment", "apartment_block", "land", "shop", "office"] as const;
export const LISTING_TYPES = ["sale", "rent", "both"] as const;
export const LISTING_STATUSES = ["available", "reserved", "sold"] as const;

export type LeadSource = (typeof LEAD_SOURCES)[number];
export type LeadStatus = (typeof LEAD_STATUSES)[number];
export type LeadInterest = (typeof LEAD_INTERESTS)[number];

export type Lead = {
  id: string; name: string; phone: string | null; email: string | null; source: LeadSource; status: LeadStatus;
  interest: LeadInterest; budget: number | null; message: string | null; notes: string | null; lost_reason: string | null;
  property_id: string | null; created_at: string;
  property: { title: string } | null;
  client: { id: string } | null;
};

export type Listing = {
  id: string; title: string; property_type: string; listing_type: string; location: string | null; description: string | null;
  price: number | null; rent_amount: number | null; size_sqm: number | null; bedrooms: number | null; bathrooms: number | null;
  photo_urls: string[]; status: string; published: boolean; updated_at: string;
};

export type WebProject = {
  id: string; title: string; slug: string; location: string | null; category: string | null; summary: string | null; body: string | null;
  cover_url: string | null; year: number | null; sort_order: number; published: boolean; published_at: string | null;
};
export type WebPhoto = { id: string; title: string | null; photo_url: string; web_project_id: string | null; sort_order: number; published: boolean };
export type WebVideo = { id: string; title: string; youtube_url: string; description: string | null; sort_order: number; published: boolean };
export type WebNews = {
  id: string; title: string; slug: string; summary: string | null; body: string | null; cover_url: string | null; published: boolean; published_at: string | null;
};

/** Marketing, the general manager and the owner write everything here; only management deletes leads. */
export function marketingRights(a: Pick<AuthContextValue, "hasRole">) {
  const mgmt = a.hasRole("owner", "general_manager");
  return { write: mgmt || a.hasRole("marketing", "real_estate_officer"), deleteLeads: mgmt };
}

const num = (v: unknown) => (v == null ? null : Number(v));

export async function loadLeads(): Promise<Lead[]> {
  const rows = must(await supabase.from("leads")
    .select("id, name, phone, email, source, status, interest, budget, message, notes, lost_reason, property_id, created_at, property:properties(title), client:clients(id)")
    .order("created_at", { ascending: false })) as unknown as Array<Lead & { client: { id: string } | Array<{ id: string }> | null }>;
  // clients.lead_id is unique, but PostgREST may still return the embed as a list.
  return rows.map((l) => ({ ...l, budget: num(l.budget), client: Array.isArray(l.client) ? l.client[0] ?? null : l.client }));
}

export async function loadListings(): Promise<Listing[]> {
  const rows = must(await supabase.from("properties")
    .select("id, title, property_type, listing_type, location, description, price, rent_amount, size_sqm, bedrooms, bathrooms, photo_urls, status, published, updated_at")
    .order("updated_at", { ascending: false })) as Listing[];
  return rows.map((p) => ({ ...p, price: num(p.price), rent_amount: num(p.rent_amount), size_sqm: num(p.size_sqm), photo_urls: p.photo_urls ?? [] }));
}

export async function loadWebProjects(): Promise<WebProject[]> {
  return must(await supabase.from("web_projects")
    .select("id, title, slug, location, category, summary, body, cover_url, year, sort_order, published, published_at")
    .order("sort_order").order("title")) as WebProject[];
}
export async function loadWebPhotos(): Promise<WebPhoto[]> {
  return must(await supabase.from("web_gallery").select("id, title, photo_url, web_project_id, sort_order, published")
    .order("sort_order").order("created_at", { ascending: false })) as WebPhoto[];
}
export async function loadWebVideos(): Promise<WebVideo[]> {
  return must(await supabase.from("web_videos").select("id, title, youtube_url, description, sort_order, published")
    .order("sort_order").order("created_at", { ascending: false })) as WebVideo[];
}
export async function loadWebNews(): Promise<WebNews[]> {
  return must(await supabase.from("web_news").select("id, title, slug, summary, body, cover_url, published, published_at")
    .order("created_at", { ascending: false })) as WebNews[];
}

/** Upload a photo to the public "website" bucket (shrunk first) and return its public address. */
export async function uploadWebsitePhoto(folder: string, file: File): Promise<string> {
  const blob = await compressImage(file);
  const ext = blob.type === "image/jpeg" && !/\.jpe?g$/i.test(file.name) ? ".jpg" : "";
  const path = `${folder}/${crypto.randomUUID()}-${safeName(file.name)}${ext}`;
  const up = await supabase.storage.from("website").upload(path, blob, { contentType: blob.type || file.type, upsert: false });
  if (up.error) throw new Error(up.error.message);
  return supabase.storage.from("website").getPublicUrl(path).data.publicUrl;
}

/** Remove a file of the website bucket by its public address (ignored if it is not ours). */
export async function removeWebsitePhoto(url: string) {
  const marker = "/storage/v1/object/public/website/";
  const i = url.indexOf(marker);
  if (i < 0) return;
  await supabase.storage.from("website").remove([decodeURIComponent(url.slice(i + marker.length))]);
}

export const slugify = (s: string) =>
  s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);

export const youtubeId = (url: string) => url.match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([A-Za-z0-9_-]{11})/)?.[1] ?? null;

/** Counts by a key, in the order of `keys` (missing ones count 0). */
export function countBy<T>(rows: T[], key: (r: T) => string, keys: readonly string[]) {
  const m = new Map<string, number>(keys.map((k) => [k, 0]));
  for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + 1);
  return [...m.entries()].map(([k, n]) => ({ key: k, n }));
}
