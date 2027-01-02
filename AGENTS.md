<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `add_connector` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Project rules

- Project store initialization must be deterministic and generate its first id only after browser hydration; saved ids are preserved — Worker startup forbids module-scope randomness.
- Pre-export validation is a pure function in `src/lib/typecraft/preflight.ts`; errors block font download, warnings can be overridden — keeps the rules unit-testable and UI-independent.
- OpenType naming/style-linking rules live in pure `src/lib/typecraft/naming.ts`; `finalizeSfnt` in `font.ts` replaces opentype.js's name table and patches OS/2/head fields — opentype.js writes blank names, weight 500 and a fixed fontRevision, which real apps misread.
- `opentype.js` is listed in Vite `ssr.noExternal` — its CommonJS entry breaks named imports during SSR.
- Tamil syllables (கு, டி, க்ஷ …) are stored as glyph records keyed by append-only private ids from `src/lib/typecraft/tamil.ts`, exported unencoded and reached via a hand-written GSUB (`gsub.ts`, scripts DFLT/taml/tml2) — declaring tml2 makes browsers run the Indic shaper that reorders ெ ே ை; the live sandbox loads the same `buildOtf` bytes as the download so preview shaping matches installed fonts.
- Tamil syllable spacing lives in the project's `syllableSpacing` map (keyed by syllable text); `syllables.ts` decides what is adjustable — joined syllables use their glyph's bearings, letter+sign pairs become GPOS kern pairs in visual (post-reordering) order, pulli forms get extra advance — so preview and downloads apply identical spacing.
- Multiple font projects: the open one stays in the persisted main store; `library.ts` keeps every project as an IndexedDB snapshot plus an index (refreshed when the gallery opens or on switch), and switching flushes the store write immediately — so existing single-project saves keep working and a quick reload never reverts a switch.
- Template page formats (paper / iPad) are `PageSpec`s in `template.ts`; every layout carries its spec and uploads are read with the project's `templateFormat` — fiducial homography makes any page size work as long as slot geometry comes from the same spec.
- In-app drawing (`/draw`) stores pen strokes on the glyph record and rasterises them with the pure `strokesToTile` in `drawing.ts` into the same em-spanning tile a scan produces, then traces with Potrace — so drawn and scanned glyphs share one pipeline, Studio edits and export.
- The Draw page preview uses `fontCompiler.ts` (opentype.js straight from pen-stroke outlines: 500 px canvas em, baseline y=400, advance = lsb + bbox width + rsb), loaded with FontFace before tracing finishes. Tamil text still uses the full `buildOtf` font because only that font has the GSUB syllables — so drawn English letters show up instantly while Tamil keeps correct shaping.
- Accounts: one root `AuthProvider` owns identity and recovery events; cloud JSON rebuilds drawn tiles from strokes and preserves scans using the smaller of RLE/base64 (reads legacy RLE) — saved fonts reopen editable without competing auth listeners or noisy-scan JSON expansion.
- Download tiers: `exportTier.ts` keeps tier filtering pure; `useFullExport` centrally controls testing access separately from paid entitlement — future checkout must not mistake testing access for a purchase.
- SVG drawing guides fit measured shaped ink after fonts load, preserving the shared baseline; new Tamil joined-form ids are append-only — this prevents clipping and keeps saved glyph mappings stable.
- All UI font downloads use `compileDownload` after tier filtering and preflight; browser preview bytes remain accessible and are not a secure paywall.
- Cloud saves use a serial queue bound to the initiating account and project snapshot; cloud query keys include user id — account switches cannot redirect queued work or reuse another account's cache.
- Both drawing screens share browser-persisted pen settings; stroke records keep their pen style and use the same outline for live ink, thumbnails, raster tracing and font compilation — navigation preserves the nib and exports preserve the brush.
- Pencil samples use time-based, speed-bounded position/pressure stabilization before stroke storage, independent of outline smoothing and persisted with pen settings; cache the pad rectangle per stroke — Safari jitter must not amplify sensitivity or change saved/exported geometry.
- Failed lazy page imports recover through a session-storage-bounded, cache-busted document reload after connectivity returns and pending drawings save successfully; Router invalidation alone reuses rejected modules, and persistent failures must not loop.
- Load the home page's sample tracing pipeline on demand, not during page import — optional font-processing dependencies must not block the initial screen.
- Template Tamil references use one repertoire-wide measured em scale and shared body/baseline guides after explicit font loading — wide syllables must not shrink their consonants independently; scan slot geometry stays unchanged.
- Failed IndexedDB writes retain the pending snapshot; account saves retry authentication/transient failures once and report local success separately — failures must not discard editable work or create unbounded retries.
- Cloud saves send traced scans as outlines only (raw scan tiles stay in IndexedDB); untraced scans still sync their tile — keeps PDF-template fonts under the upload size limit.

- Uploaded glyph touch-ups retain an immutable `scanOutline`; retracing combines it with only the new stroke contours, and Draw renders it below live ink — preserves scanned geometry through undo and account reopening.
