# OpportunityOS

OpportunityOS helps students discover opportunities, compare eligibility, prepare tailored application documents, and review each application before submitting it themselves.

## Stack

- Frontend: HTML, CSS, and vanilla JavaScript
- Backend: Supabase Postgres, Auth, Storage, and Edge Functions
- Search: SerpAPI
- AI: an OpenAI-compatible provider configured through Edge Function secrets

## Setup

1. Create a Supabase project and link the repository with the Supabase CLI.
2. Apply every migration in `supabase/migrations/`, including `005_profile_enrichment_and_verification.sql` and `006_fix_opportunity_and_application_constraints.sql` (for a linked project, run `supabase db push`). Migration 006 stops with an explicit error if duplicate active applications need resolving first.
3. Configure the Edge Function secrets used by the app:

   ```text
   SUPABASE_URL
   SUPABASE_ANON_KEY
   SUPABASE_SERVICE_ROLE_KEY
   SERPAPI_KEY
   AI_API_KEY
   AI_BASE_URL
   AI_MODEL
   CRON_SECRET
   ```

   `SERPAPI_KEY` enables web discovery. The AI secrets enable document generation and AI matching. `CRON_SECRET` protects the scheduled notification route. Set secrets with `supabase secrets set NAME=value`; never commit secret values.

4. Deploy the consolidated Edge Function:

   ```bash
   supabase functions deploy main-api
   ```

   `supabase/config.toml` configures the function import map and disables platform JWT verification; authenticated user routes validate the caller's Supabase JWT themselves. The notifications route requires its separate `CRON_SECRET` bearer token.

5. Serve the static app through a local server or deploy it to a static host. Update the public Supabase URL and publishable/anon key in `app.js` for your project.

## Discovery and review

The `main-api/discover-web` route searches the configured target groups. Web search results and seeded/source-synced listings are **unverified**; they must not be treated as active openings. Check the official listing in the app and confirm eligibility before preparing an application. Eligibility estimates are informational, not guarantees.

The app prepares drafts and tailored documents for user review. It does not submit applications automatically.

## Search and AI discovery

The public Vercel origin is `https://opportunityos-pi.vercel.app/`. Root-level `robots.txt`, `sitemap.xml`, `llms.txt`, `ai.txt`, and `humans.txt` describe the public app; the sitemap intentionally lists only the public root because dashboard pages are authenticated and use client-side hash routes. The Vercel configuration adds baseline security headers and a `security.txt` alias. `llms.txt` follows a proposed convention, while `ai.txt` is project-specific and is not a standardized crawler policy. If the production domain changes, update the canonical URL and structured data in `index.html` and the URLs in these discovery files.

## Profile and document privacy

Only enter information needed for your use of the app. Do not upload passport, bank, caste/disability, or family-income records unless a specific official application requires them. Uploaded files are stored in the user's private Supabase Storage bucket until deleted. Profile and project PDF import extracts selectable text locally in the browser using a pinned PDF.js module loaded on demand; the PDF is not uploaded or sent to the AI provider. Scanned/image-only PDFs are not supported. Profile, project, resume, and CV exports are generated in the browser as PDF, DOCX, TXT, ODT, or RTF; export content is not uploaded. The PDF/Office export libraries are loaded from pinned public CDNs when first needed. When you generate documents or run eligibility matching, relevant profile and opportunity information is sent to the AI provider configured for the Edge Function. Review the provider's data policy before configuring it. Generated documents should be reviewed and edited before use.

## Edge Function routes

All routes are served by `supabase/functions/main-api/index.ts`:

- `/health-check`
- `/discover-web`
- `/opportunity-sync`
- `/eligibility-engine`
- `/application-preparation`
- `/document-generator`
- `/notifications` (cron-secret protected)
