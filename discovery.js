// Read-only metadata helpers for skills that were not part of the original
// six-upstream catalogue. Discovery never loads code from a skill: it only
// reads its SKILL.md heading/frontmatter and local Git configuration.

const ACCENTS = ['#ff9566', '#42c7b8', '#a99bff', '#f4bd58', '#62a8ff', '#ed86ba', '#82cc70', '#e8846c'];

function compact(value, max = 220) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function unquote(value) {
  const text = value.trim();
  if (text[0] === '"') {
    // A YAML comment may follow the closing quote: `"text" # note`.
    for (let index = 1; index < text.length; index += 1) {
      if (text[index] !== '"' || text[index - 1] === '\\') continue;
      try { return JSON.parse(text.slice(0, index + 1)); } catch {}
      break;
    }
  }
  if (text[0] === "'") {
    for (let index = 1; index < text.length; index += 1) {
      if (text[index] !== "'") continue;
      if (text[index + 1] === "'") { index += 1; continue; }
      return text.slice(1, index).replace(/''/g, "'");
    }
  }
  return text.replace(/\s+#.*$/, '');
}

/** Parse the small, human-authored YAML subset used by SKILL.md metadata. */
export function parseSkillMetadata(raw, fallbackName = '') {
  const text = String(raw ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').slice(0, 128 * 1024);
  const fields = {};
  const lines = text.split('\n');
  if (lines[0]?.trim() === '---') {
    let end = -1;
    for (let index = 1; index < lines.length && index < 600; index += 1) if (lines[index].trim() === '---') { end = index; break; }
    if (end > 0) {
      for (let index = 1; index < end; index += 1) {
        const match = lines[index].match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
        if (!match || Object.hasOwn(fields, match[1])) continue;
        const key = match[1];
        const first = match[2].trim();
        if (/^[>|][+-]?$/.test(first)) {
          const chunks = [];
          while (index + 1 < end && (/^\s+/.test(lines[index + 1]) || lines[index + 1].trim() === '')) {
            index += 1; chunks.push(lines[index].trim());
          }
          fields[key] = chunks.join(first.startsWith('|') ? '\n' : ' ').trim();
        } else {
          const chunks = [first];
          while (index + 1 < end && /^\s+/.test(lines[index + 1]) && !lines[index + 1].match(/^\s+[A-Za-z0-9_-]+:\s/)) {
            index += 1; chunks.push(lines[index].trim());
          }
          fields[key] = unquote(chunks.join(' '));
        }
      }
    }
  }
  const heading = text.match(/^#\s+(.+?)\s*$/m)?.[1] || '';
  const name = compact(fields.name || fields.title || heading || fallbackName, 80) || '自动发现的技能';
  const description = compact(fields.description || fields.summary || heading || '从本地技能目录自动发现的技能。', 220);
  const firstSentence = description.split(/[。！？!?\n]/)[0] || description;
  const tagline = compact(firstSentence, 42);
  return { name, description, tagline: tagline || description };
}

/** Normalize only GitHub remotes; other hosts stay explicitly local. */
export function normalizeGitHubRemote(remote) {
  const value = String(remote ?? '').trim();
  const match = value.match(/^(?:git@github\.com:|(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?(?:www\.)?github\.com(?::\d+)?\/|[A-Za-z0-9_.-]+@github\.com:)([^?#\s]+)/i);
  if (!match) return null;
  const parts = match[1].replace(/[\\/]+$/, '').replace(/\.git$/i, '').split('/').filter(Boolean);
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,98})$/.test(owner) || !/^[A-Za-z0-9_.-]{1,100}$/.test(repo) || repo === '.' || repo === '..') return null;
  return `${owner}/${repo}`;
}

/** Deterministic presentation derived from the folder name, never remote data. */
export function autoSkillPresentation(id) {
  const chars = [...String(id).replace(/^[^A-Za-z0-9\u3400-\u9fff]+/, '')];
  const glyph = (chars[0] || '技').toUpperCase();
  let hash = 0;
  for (const char of String(id)) hash = ((hash * 31) + char.codePointAt(0)) >>> 0;
  return { glyph, accent: ACCENTS[hash % ACCENTS.length] };
}

/** Valid single-directory skill ids. Slashes and dot-prefixed names are excluded. */
export function isDiscoverableName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 96 && name !== '.' && name !== '..' && !name.startsWith('.') && !/[\\/\0\r\n\t]/.test(name);
}
