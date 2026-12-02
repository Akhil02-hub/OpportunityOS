# Test Report

## Implemented and functional (requires your Supabase keys)

| Feature | How to verify |
|---|---|
| Sign up / sign in / sign out | Auth screen |
| Session persistence | Refresh the page — you remain signed in |
| Profile CRUD (personal, education, skills, experience, achievements, certifications, preferences) | Profile page → add/edit/delete → refresh |
| Resume PDF profile import | Master Profile → choose a text-based PDF → review personal fields and confirm other sections |
| Projects CRUD | Projects page |
| Profile and project exports | Export a full profile, all projects, or one project as PDF, DOCX, TXT, ODT, or RTF |
| Document upload + download | Documents page → upload → download |
| Manual opportunity add | Discover → "Add opportunity" |
| Opportunity list + search + category filter | Discover |
| Eligibility & match scoring | Discover → "Analyse" → Recommended page |
| AI resume / CV / cover letter / SOP generation | Document Studio / Resume Studio or from Approval Queue |
| Generated document export | Resume & CV Studio or Document Studio → Download in PDF, DOCX, TXT, ODT, or RTF |
| Application draft creation | Recommended → "Prepare application" |
| Approval queue (approve / reject) | Approval Queue page |
| Document editing | Approval Queue → Review |
| Application tracker + status updates | My Applications |
| Analytics | Analytics page |
| Source management + RSS sync | Sources page → Add source → Test |
| RLS enforcement | Two test users cannot read each other's rows |

## Implemented, awaiting credentials
| Feature | Requirement |
|---|---|
| Real AI matching / generation | `AI_API_KEY` in Edge Function secrets |
| Email notifications | Email provider credentials (not wired) |
| Authorized API source connectors | Per-source credentials (LinkedIn, Internshala, etc.) — must be authorized, not scraped |

## Not implemented (deliberately)
| Feature | Reason |
|---|---|
| Universal auto-submit bot | No reliable authorized mechanism across portals; would bypass CAPTCHAs / ToS |
| Auto-acceptance of legal declarations | Forbidden by design |

## Blocked by external platform limitations
| Feature | Blocker |
|---|---|
| LinkedIn / Internshala / Unstop live ingestion | No public authorized API |
| ATS auto-fill in third-party portals | No stable, permitted automation surface |