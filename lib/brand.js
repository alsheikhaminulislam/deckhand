// The maker's icon in the footer. It is fetched by the server now and then, so a new logo appears by itself
// and visitors' browsers never contact another site.
import { readFileSync } from 'node:fs';
import { BRAND } from '../public/brand.js';

let icon = { body: readFileSync(new URL('../public/brand.svg', import.meta.url)), type: 'image/svg+xml' };
export const brandIcon = () => icon;

const TYPES = ['image/svg+xml', 'image/png', 'image/x-icon', 'image/vnd.microsoft.icon', 'image/webp'];
export async function refreshBrandIcon() {
  if (process.env.DECKHAND_FAKE) return;
  try {
    const res = await fetch(BRAND.icon, { signal: AbortSignal.timeout(10_000) });
    const type = res.headers.get('content-type')?.split(';')[0].trim();
    if (!res.ok || !TYPES.includes(type) || Number(res.headers.get('content-length')) > 300_000) return;
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length && body.length < 300_000) icon = { body, type };
  } catch { /* the copy that came with the panel is used */ }
}
