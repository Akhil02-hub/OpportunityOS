const assert = require('node:assert/strict');
const test = require('node:test');
const { extractPdfText, extractProfile, extractProject } = require('../pdf-import.js');

test('rejects non-PDF and oversized files before loading the parser', async () => {
  await assert.rejects(
    extractPdfText({ name: 'resume.txt', type: 'text/plain', size: 12 }),
    /Choose a PDF file/,
  );
  await assert.rejects(
    extractPdfText({ name: 'resume.pdf', type: 'application/pdf', size: 10 * 1024 * 1024 + 1 }),
    /10 MB or smaller/,
  );
});

test('extracts common profile details and links from resume text', () => {
  const profile = extractProfile(`Jordan Lee
jordan.lee@example.com
+1 (415) 555-0134
linkedin.com/in/jordan-lee
github.com/jordanlee

PROFESSIONAL SUMMARY
Software engineer building accessible web applications.

SKILLS
TypeScript, React, PostgreSQL`);

  assert.equal(profile.full_name, 'Jordan Lee');
  assert.equal(profile.email, 'jordan.lee@example.com');
  assert.equal(profile.phone, '+1 (415) 555-0134');
  assert.equal(profile.linkedin_url, 'https://linkedin.com/in/jordan-lee');
  assert.equal(profile.github_url, 'https://github.com/jordanlee');
  assert.match(profile.summary, /accessible web applications/);
});

test('extracts structured education, skills, experience, achievements, and certifications', () => {
  const profile = extractProfile(`Jordan Lee

EDUCATION
Bachelor of Technology in Computer Science
Example University
2021 - 2025 | CGPA: 8.7

SKILLS
TypeScript, React, PostgreSQL

EXPERIENCE
Software Engineer Intern at Acme | 2024 - 2025

ACHIEVEMENTS
Regional Hackathon Winner

CERTIFICATIONS
AWS Certified Cloud Practitioner`);

  assert.equal(profile.education[0].institution, 'Example University');
  assert.equal(profile.education[0].branch, 'Computer Science');
  assert.equal(profile.education[0].start_year, 2021);
  assert.deepEqual(profile.skills.map((skill) => skill.name), ['TypeScript', 'React', 'PostgreSQL']);
  assert.equal(profile.experience[0].company, 'Acme');
  assert.equal(profile.experience[0].position, 'Software Engineer Intern');
  assert.equal(profile.achievements[0].title, 'Regional Hackathon Winner');
  assert.equal(profile.certifications[0].name, 'AWS Certified Cloud Practitioner');
});

test('extracts structured project details and URLs', () => {
  const project = extractProject(`DESCRIPTION:
An opportunity tracking dashboard.

PROBLEM:
Students need to track applications.

SOLUTION:
Built a searchable dashboard.

TECHNOLOGIES:
React, TypeScript, Supabase

CONTRIBUTION:
Designed and built the frontend.

RESULTS:
Supports saved opportunities.

https://github.com/jordan/opportunity-os
https://opportunity-os.vercel.app`, 'opportunity-os.pdf');

  assert.equal(project.name, 'opportunity os');
  assert.equal(project.problem, 'Students need to track applications.');
  assert.equal(project.solution, 'Built a searchable dashboard.');
  assert.deepEqual(project.technologies, ['TypeScript', 'React', 'Supabase']);
  assert.equal(project.github_url, 'https://github.com/jordan/opportunity-os');
  assert.equal(project.live_url, 'https://opportunity-os.vercel.app');
});
