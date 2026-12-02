(function (root) {
  const PDF_JS_VERSION = '6.5.438';
  const MAX_PDF_BYTES = 10 * 1024 * 1024;
  const MAX_PDF_PAGES = 30;
  const MAX_PDF_TEXT_LENGTH = 100_000;
  const PDF_JS_SOURCE = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDF_JS_VERSION}/build/pdf.mjs`;
  const PDF_WORKER_SOURCE = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDF_JS_VERSION}/build/pdf.worker.mjs`;

  const SECTION_ALIASES = [
    'summary', 'professional summary', 'profile', 'professional profile', 'objective', 'career objective',
    'skills', 'technical skills', 'core skills', 'technical expertise', 'technologies', 'technology stack',
    'tech stack', 'projects', 'personal projects', 'academic projects', 'selected projects',
    'project name', 'project title', 'project description', 'description', 'overview', 'about the project',
    'problem', 'problem statement', 'challenge', 'solution', 'approach', 'architecture', 'system design',
    'design', 'contribution', 'my contribution', 'role', 'responsibilities', 'results', 'impact', 'outcomes',
    'metrics', 'experience', 'work experience', 'professional experience', 'internship experience',
    'education', 'certifications', 'awards', 'achievements', 'contact', 'contact information', 'links',
    'category',
  ];

  const TECHNOLOGIES = [
    'TypeScript', 'JavaScript', 'React Native', 'Next.js', 'Node.js', 'Express.js', 'Vue.js', 'Angular',
    'Spring Boot', ' scikit-learn', 'Tailwind CSS', 'React', 'Python', 'Java', 'C++', 'C#', 'Go', 'Rust',
    'PHP', 'Ruby', 'Swift', 'Kotlin', 'Dart', 'Flutter', 'HTML', 'CSS', 'Express', 'FastAPI', 'Flask',
    'Django', 'PostgreSQL', 'MySQL', 'MongoDB', 'Supabase', 'Firebase', 'Redis', 'SQLite', 'Docker',
    'Kubernetes', 'AWS', 'Azure', 'GCP', 'Google Cloud', 'TensorFlow', 'PyTorch', 'Pandas', 'NumPy',
    'OpenAI', 'Groq', 'GraphQL', 'REST API', 'Git', 'GitHub', 'Vercel', 'Netlify',
  ].map((technology) => technology.trim());

  let pdfLibraryPromise;

  function normalizeHeading(value) {
    return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function headingForLine(line) {
    const trimmed = line.trim();
    const colonIndex = trimmed.indexOf(':');
    const headingText = colonIndex >= 0 ? trimmed.slice(0, colonIndex) : trimmed;
    const normalized = normalizeHeading(headingText);
    if (!SECTION_ALIASES.includes(normalized)) return null;
    return {
      name: normalized,
      inline: colonIndex >= 0 ? trimmed.slice(colonIndex + 1).trim() : '',
    };
  }

  function extractSection(text, aliases) {
    const wanted = new Set(aliases.map(normalizeHeading));
    const lines = String(text || '').replace(/\r/g, '').split('\n');
    let active = false;
    const result = [];

    for (const line of lines) {
      const heading = headingForLine(line);
      if (heading) {
        if (active) break;
        if (wanted.has(heading.name)) {
          active = true;
          if (heading.inline) result.push(heading.inline);
        }
      } else if (active && line.trim()) {
        result.push(line.trim());
      }
    }

    return result.join('\n').trim();
  }

  function cleanCandidateUrl(value) {
    const candidate = String(value || '').replace(/^[[(<{]+/, '').replace(/[.,;:!?)}\]>]+$/, '');
    if (!candidate) return '';
    const withScheme = /^https?:\/\//i.test(candidate) ? candidate : `https://${candidate.replace(/^www\./i, 'www.')}`;
    try {
      const parsed = new URL(withScheme);
      if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname.includes('.')) return '';
      return parsed.toString().replace(/\/$/, '');
    } catch {
      return '';
    }
  }

  function extractUrls(text) {
    const patterns = [
      /\bhttps?:\/\/[^\s<>"'`]+/gi,
      /\bwww\.[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\s<>"'`]*)?/gi,
      /\b(?:linkedin\.com|github\.com|leetcode\.com|hackerrank\.com|codechef\.com|codeforces\.com|kaggle\.com|devfolio\.co|unstop\.com|youtube\.com|youtu\.be|vimeo\.com|[a-z0-9-]+\.vercel\.app|[a-z0-9-]+\.netlify\.app|[a-z0-9-]+\.github\.io)(?:\/[^\s<>"'`]*)?/gi,
    ];
    const found = [];
    for (const pattern of patterns) {
      for (const match of String(text || '').matchAll(pattern)) {
        const url = cleanCandidateUrl(match[0]);
        if (url && !found.includes(url)) found.push(url);
      }
    }
    return found;
  }

  function extractEmail(text) {
    const match = String(text || '').match(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i);
    return match ? match[0].toLowerCase() : '';
  }

  function extractPhone(text) {
    const candidates = String(text || '').match(/(?:\+\s?\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?)?\d[\d\s().-]{7,16}\d/g) || [];
    const candidate = candidates.find((value) => {
      const digits = value.replace(/\D/g, '');
      return digits.length >= 10 && digits.length <= 15;
    });
    return candidate ? candidate.trim().replace(/\s+/g, ' ') : '';
  }

  function sectionLines(text, aliases) {
    return extractSection(text, aliases).split(/\r?\n/)
      .map((line) => line.replace(/^[\s|•\-–—*]+/, '').trim())
      .filter(Boolean);
  }

  function extractSkills(text) {
    const section = extractSection(text, ['skills', 'technical skills', 'core skills', 'technical expertise', 'technologies', 'technology stack', 'tech stack']);
    const seen = new Set();
    return section.split(/[,\n;|•]+/)
      .map((value) => value.replace(/^[\s\-–—*]+|[\s.]+$/g, '').trim())
      .filter((name) => {
        const key = name.toLowerCase();
        if (name.length < 2 || name.length > 80 || seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 60)
      .map((name) => ({ name, category: 'Other' }));
  }

  function extractEducation(text) {
    const lines = sectionLines(text, ['education']);
    if (!lines.length) return [];
    const joined = lines.join(' ');
    const institution = lines.find((line) => /\b(university|college|institute|school|academy)\b/i.test(line));
    if (!institution) return [];
    const degree = lines.find((line) => /\b(bachelor|master|b\.?tech|b\.?e\.?|m\.?tech|m\.?e\.?|bsc|msc|ph\.?d|diploma|degree|high school)\b/i.test(line)) || '';
    const branchMatch = degree.match(/\bin\s+(.+)$/i);
    const years = joined.match(/\b((?:19|20)\d{2})\s*[-–—]\s*((?:19|20)\d{2})\b/);
    const cgpaMatch = joined.match(/\b(?:cgpa|gpa|grade)\s*[:=-]?\s*(\d+(?:\.\d+)?)/i);
    return [{
      institution: institution.slice(0, 200),
      degree: degree.slice(0, 120) || null,
      branch: branchMatch ? branchMatch[1].trim().slice(0, 120) : null,
      start_year: years ? Number(years[1]) : null,
      end_year: years ? Number(years[2]) : null,
      cgpa: cgpaMatch ? Number(cgpaMatch[1]) : null,
    }];
  }

  function extractExperience(text) {
    const lines = sectionLines(text, ['experience', 'work experience', 'professional experience', 'internship experience']);
    const rows = [];
    for (const line of lines) {
      let position = '';
      let company = '';
      const atMatch = line.match(/^(.+?)\s+(?:at|@)\s+([^|,]+?)(?:\s*[|,]\s*(.*))?$/i);
      if (atMatch) {
        position = atMatch[1].trim();
        company = atMatch[2].trim();
      } else {
        const parts = line.split(/\s+[|•]\s+/).map((part) => part.trim()).filter(Boolean);
        if (parts.length >= 2) {
          position = parts[0];
          company = parts[1];
        }
      }
      if (!company) continue;
      const years = line.match(/\b((?:19|20)\d{2})\s*[-–—]\s*((?:19|20)\d{2}|present|current)\b/i);
      rows.push({
        company: company.slice(0, 200),
        position: position.slice(0, 160) || null,
        start_date: years ? `${years[1]}-01-01` : null,
        end_date: years && /^\d{4}$/.test(years[2]) ? `${years[2]}-01-01` : null,
        current: Boolean(years && /present|current/i.test(years[2])),
        responsibilities: line.slice(0, 2000),
      });
    }
    return rows.slice(0, 20);
  }

  function extractSimpleRecords(text, aliases, fieldName) {
    return sectionLines(text, aliases)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter((line) => line.length >= 2 && line.length <= 240)
      .slice(0, 30)
      .map((line) => ({ [fieldName]: line }));
  }

  function extractName(text) {
    const ignored = new Set(SECTION_ALIASES.concat(['resume', 'curriculum vitae', 'cv']).map(normalizeHeading));
    const lines = String(text || '').replace(/\r/g, '').split('\n');
    for (const line of lines.slice(0, 8)) {
      const candidate = line.trim().replace(/^[|•\-–—\s]+|[|•\-–—\s]+$/g, '');
      if (
        candidate.length >= 2 &&
        candidate.length <= 70 &&
        !ignored.has(normalizeHeading(candidate)) &&
        !/@|https?:\/\/|www\.|\d{5,}/i.test(candidate)
      ) return candidate;
    }
    return '';
  }

  function extractProfile(text) {
    const urls = extractUrls(text);
    const profile = {
      full_name: extractName(text),
      email: extractEmail(text),
      phone: extractPhone(text),
      summary: extractSection(text, ['summary', 'professional summary', 'profile', 'professional profile', 'objective', 'career objective']).slice(0, 2000),
      education: extractEducation(text),
      skills: extractSkills(text),
      experience: extractExperience(text),
      achievements: extractSimpleRecords(text, ['achievements', 'awards'], 'title'),
      certifications: extractSimpleRecords(text, ['certifications'], 'name'),
    };
    const codingProfiles = {};
    const socialUrls = [];

    for (const url of urls) {
      const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
      if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) profile.linkedin_url ||= url;
      else if (host === 'github.com' || host.endsWith('.github.com')) profile.github_url ||= url;
      else if (host === 'leetcode.com' || host.endsWith('.leetcode.com')) codingProfiles.leetcode_profile ||= url;
      else if (host === 'hackerrank.com' || host.endsWith('.hackerrank.com')) codingProfiles.hackerrank_profile ||= url;
      else if (host === 'codechef.com' || host.endsWith('.codechef.com')) codingProfiles.codechef_profile ||= url;
      else if (host === 'codeforces.com' || host.endsWith('.codeforces.com')) codingProfiles.codeforces_profile ||= url;
      else if (host === 'kaggle.com' || host.endsWith('.kaggle.com')) codingProfiles.kaggle_profile ||= url;
      else if (host === 'devfolio.co' || host.endsWith('.devfolio.co')) codingProfiles.devfolio_profile ||= url;
      else if (host === 'unstop.com' || host.endsWith('.unstop.com')) codingProfiles.unstop_profile ||= url;
      else if (!/(youtube|youtu\.be|vimeo)\./i.test(host)) socialUrls.push(url);
    }

    profile.portfolio_url = urls.find((url) => /portfolio/i.test(url)) || '';
    profile.personal_website = socialUrls.find((url) => url !== profile.portfolio_url) || '';
    profile.social_links = socialUrls.filter((url) => url !== profile.portfolio_url && url !== profile.personal_website).join(', ');
    return { ...profile, ...codingProfiles };
  }

  function detectTechnologies(text) {
    const source = String(text || '');
    return TECHNOLOGIES.filter((technology) => {
      const escaped = technology.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(source);
    });
  }

  function filenameProjectName(filename) {
    return String(filename || '')
      .replace(/\.pdf$/i, '')
      .replace(/[_-]+/g, ' ')
      .replace(/\b(resume|curriculum vitae|cv|project|report|documentation)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
  }

  function extractProject(text, filename) {
    const urls = extractUrls(text);
    const projectName = extractSection(text, ['project name', 'project title']).split('\n')[0].trim();
    const description = extractSection(text, ['project description', 'description', 'overview', 'about the project']) ||
      String(text || '').trim().split('\n').filter(Boolean).slice(1).join('\n');
    const githubUrl = urls.find((url) => /(^|\.)github\.com$/i.test(new URL(url).hostname));
    const videoUrl = urls.find((url) => /(youtube\.com|youtu\.be|vimeo\.com)$/i.test(new URL(url).hostname));
    const liveUrl = urls.find((url) => url !== githubUrl && url !== videoUrl && !/(linkedin|leetcode|hackerrank|codechef|codeforces|kaggle|devfolio|unstop)\./i.test(new URL(url).hostname));
    const technologyText = extractSection(text, ['technologies', 'technology stack', 'tech stack', 'technical skills']) || text;
    const technologies = detectTechnologies(technologyText);
    const category = extractSection(text, ['category']).split('\n')[0].trim();
    const values = {
      name: projectName || filenameProjectName(filename),
      category,
      description: description.slice(0, 5000),
      problem: extractSection(text, ['problem', 'problem statement', 'challenge']).slice(0, 2000),
      solution: extractSection(text, ['solution', 'approach']).slice(0, 2000),
      architecture: extractSection(text, ['architecture', 'system design', 'design']).slice(0, 2000),
      technologies,
      contribution: extractSection(text, ['contribution', 'my contribution', 'role', 'responsibilities']).slice(0, 2000),
      results: extractSection(text, ['results', 'impact', 'outcomes', 'metrics']).slice(0, 2000),
      github_url: githubUrl || '',
      live_url: liveUrl || '',
      demo_url: videoUrl || '',
      skills_demonstrated: technologies,
    };
    return Object.fromEntries(Object.entries(values).filter(([, value]) =>
      Array.isArray(value) ? value.length > 0 : Boolean(value)
    ));
  }

  function loadPdfLibrary() {
    if (root.pdfjsLib) return Promise.resolve(root.pdfjsLib);
    if (pdfLibraryPromise) return pdfLibraryPromise;
    if (!root.document) return Promise.reject(new Error('PDF extraction requires a browser.'));

    pdfLibraryPromise = import(PDF_JS_SOURCE).then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_SOURCE;
      return pdfjs;
    }).catch((error) => {
      pdfLibraryPromise = null;
      throw new Error(`Could not load the PDF reader. Check your internet connection and retry. ${error.message || ''}`.trim());
    });
    return pdfLibraryPromise;
  }

  async function extractPdfText(file) {
    if (!file || (!/\.pdf$/i.test(file.name || '') && file.type !== 'application/pdf')) {
      throw new Error('Choose a PDF file.');
    }
    if (file.size > MAX_PDF_BYTES) throw new Error('PDFs must be 10 MB or smaller.');
    const pdfjs = await loadPdfLibrary();
    const loadingTask = pdfjs.getDocument({ data: await file.arrayBuffer() });
    const pdf = await loadingTask.promise;
    try {
      if (pdf.numPages > MAX_PDF_PAGES) {
        throw new Error(`PDFs must contain ${MAX_PDF_PAGES} pages or fewer.`);
      }
      const pages = [];
      let totalLength = 0;
      for (let pageNumber = 1; pageNumber <= pdf.numPages && totalLength < MAX_PDF_TEXT_LENGTH; pageNumber++) {
        const page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();
        const lines = [];
        let currentLine = '';
        let previousY = null;
        for (const item of content.items) {
          if (!item || typeof item.str !== 'string') continue;
          const y = Array.isArray(item.transform) ? item.transform[5] : null;
          if (currentLine && y !== null && previousY !== null && Math.abs(y - previousY) > 2) {
            lines.push(currentLine.trim());
            currentLine = '';
          }
          if (item.str.trim()) currentLine += `${item.str.trim()} `;
          if (item.hasEOL) {
            if (currentLine.trim()) lines.push(currentLine.trim());
            currentLine = '';
          }
          previousY = y;
        }
        if (currentLine.trim()) lines.push(currentLine.trim());
        const pageText = lines.join('\n');
        pages.push(pageText);
        totalLength += pageText.length;
      }
      const text = pages.join('\n').slice(0, MAX_PDF_TEXT_LENGTH).trim();
      if (!text) throw new Error('No selectable text found. Scanned/image-only PDFs are not supported.');
      return text;
    } finally {
      await pdf.destroy();
    }
  }

  const api = Object.freeze({ extractPdfText, extractProfile, extractProject });
  root.OpportunityPdfImport = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
