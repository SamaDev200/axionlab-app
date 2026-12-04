import { sanitizeText } from './db.js';

const IP_REGEX =
  /\b((?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?::\d{1,5})?(?:\/\d{1,2})?)\b/;

const COORD_PAIR_REGEX = /(-?\d{1,2}\.\d{3,})\s*[,;\s]\s*(-?\d{1,3}\.\d{3,})/;

function stripMarkdownDecorators(str) {
  return str
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .trim();
}

function detectHeadingLevels(lines) {
  const levels = new Set();
  for (const line of lines) {
    const m = line.match(/^(#{1,4})\s+\S/);
    if (m) levels.add(m[1].length);
  }
  if (levels.has(2) && levels.has(3)) {
    return { districtLevel: 2, postLevel: 3 };
  }
  if (levels.has(1) && levels.has(2) && !levels.has(3)) {
    return { districtLevel: 1, postLevel: 2 };
  }
  if (levels.has(1) && levels.has(3)) {
    return { districtLevel: 1, postLevel: 3 };
  }
  if (levels.has(2) && !levels.has(1) && !levels.has(3)) {
    return { districtLevel: 0, postLevel: 2 };
  }
  return { districtLevel: 1, postLevel: 2 };
}

function parseDeviceLine(rawLine) {
  let line = rawLine.trim();
  if (!line) return null;

  // Skip markdown table separators |---|---|
  if (/^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/.test(line)) {
    return null;
  }

  // Table row: | Name | IP | Note |
  if (line.includes('|')) {
    const cells = line
      .split('|')
      .map((c) => stripMarkdownDecorators(c))
      .filter((c, idx, arr) => {
        if (idx === 0 && c === '') return false;
        if (idx === arr.length - 1 && c === '') return false;
        return true;
      });

    if (cells.length >= 2) {
      const ipCellIdx = cells.findIndex((c) => IP_REGEX.test(c));
      if (ipCellIdx !== -1) {
        const ipMatch = cells[ipCellIdx].match(IP_REGEX);
        const ip = ipMatch ? ipMatch[1] : '';
        // Choose name from first non-index, non-IP cell
        let name = '';
        let note = '';
        for (let i = 0; i < cells.length; i += 1) {
          if (i === ipCellIdx) continue;
          const cell = cells[i];
          if (!name && /^\d+$/.test(cell)) continue; // skip index column like | 1 |
          if (!name) {
            name = cell;
          } else if (cell) {
            note = note ? `${note}; ${cell}` : cell;
          }
        }
        return {
          name: sanitizeText(name || 'Qurilma', 160),
          ip: sanitizeText(ip, 120),
          note: sanitizeText(note, 2000)
        };
      }
    }
    return null;
  }

  // Remove list bullets or leading numbers: "- ", "* ", "1. ", "1) "
  line = line.replace(/^(?:[-*+]\s+|\d+[.)]\s+)/, '');
  line = stripMarkdownDecorators(line);

  const ipMatch = line.match(IP_REGEX);
  if (!ipMatch) {
    return null;
  }

  const ip = ipMatch[1];
  const ipIndex = ipMatch.index ?? 0;
  const before = line.slice(0, ipIndex).replace(/[-–—:(\[\s]+$/g, '').trim();
  const after = line
    .slice(ipIndex + ip.length)
    .replace(/^[\s)\]\-–—:,;]+/g, '')
    .trim();

  return {
    name: sanitizeText(before || 'Qurilma', 160),
    ip: sanitizeText(ip, 120),
    note: sanitizeText(after, 2000)
  };
}

export function parseMarkdownInventory(markdownText) {
  if (typeof markdownText !== 'string' || !markdownText.trim()) {
    return { districts: [], posts: [], devices: [], warnings: ["Bo'sh matn."] };
  }

  const lines = markdownText.replace(/\r\n/g, '\n').split('\n');
  const { districtLevel, postLevel } = detectHeadingLevels(lines);

  const districts = [];
  const posts = [];
  const devices = [];
  const warnings = [];

  let currentDistrict = null;
  let currentPost = null;
  let seq = 0;

  function ensureDistrict(name = 'Import qilingan tuman') {
    const clean = sanitizeText(name, 160) || 'Import qilingan tuman';
    const existing = districts.find((d) => d.name.toLowerCase() === clean.toLowerCase());
    if (existing) {
      currentDistrict = existing;
      return existing;
    }
    seq += 1;
    const dist = { id: `imp_dist_${seq}`, name: clean };
    districts.push(dist);
    currentDistrict = dist;
    return dist;
  }

  function startPost(name) {
    if (!currentDistrict) {
      ensureDistrict();
    }
    seq += 1;
    const post = {
      id: `imp_post_${seq}`,
      districtId: currentDistrict.id,
      name: sanitizeText(name, 180) || `Post ${seq}`,
      location: '',
      coordinates: '',
      deviceCount: 0
    };
    posts.push(post);
    currentPost = post;
    return post;
  }

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Heading detection
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const title = stripMarkdownDecorators(headingMatch[2]);
      if (districtLevel > 0 && level === districtLevel) {
        ensureDistrict(title.replace(/^(?:tuman|district)\s*:\s*/i, ''));
        currentPost = null;
        continue;
      }
      if (level === postLevel) {
        startPost(title.replace(/^(?:post|harbiy post)\s*:\s*/i, ''));
        continue;
      }
      // Subheading under post (e.g. #### Devices) -> ignore
      continue;
    }

    // Explicit "Tuman: X" or "Post: X" lines outside headings
    const explicitDist = line.match(/^(?:[-*]\s+)?(?:tuman|district)\s*:\s*(.+)$/i);
    if (explicitDist) {
      ensureDistrict(stripMarkdownDecorators(explicitDist[1]));
      currentPost = null;
      continue;
    }

    const explicitPost = line.match(/^(?:[-*]\s+)?(?:post|harbiy post)\s*:\s*(.+)$/i);
    if (explicitPost) {
      startPost(stripMarkdownDecorators(explicitPost[1]));
      continue;
    }

    if (!currentPost) {
      // If device line appears before any post heading, create default post
      if (IP_REGEX.test(line)) {
        startPost('Post-1');
      } else {
        continue;
      }
    }

    // Post metadata: Location
    const locMatch = line.match(/^(?:[-*]\s+)?(?:joylashuv|manzil|o'rnatilgan|location|address)\s*:\s*(.+)$/i);
    if (locMatch) {
      currentPost.location = sanitizeText(stripMarkdownDecorators(locMatch[1]), 300);
      continue;
    }

    // Post metadata: Coordinates
    const coordLabelMatch = line.match(/^(?:[-*]\s+)?(?:koordinata|koordinatalar|coords|coordinates|gps|geo)\s*:\s*(.+)$/i);
    if (coordLabelMatch) {
      currentPost.coordinates = sanitizeText(stripMarkdownDecorators(coordLabelMatch[1]), 120);
      continue;
    }

    // Device line with IP
    const parsedDev = parseDeviceLine(line);
    if (parsedDev) {
      seq += 1;
      devices.push({
        id: `imp_dev_${seq}`,
        postId: currentPost.id,
        sortOrder: currentPost.deviceCount,
        name: parsedDev.name,
        ip: parsedDev.ip,
        note: parsedDev.note
      });
      currentPost.deviceCount += 1;
      continue;
    }

    // Standalone coordinate line if post has no coordinates yet
    if (!currentPost.coordinates && !IP_REGEX.test(line)) {
      const bareCoord = stripMarkdownDecorators(line.replace(/^[-*]\s+/, '')).match(COORD_PAIR_REGEX);
      if (bareCoord) {
        currentPost.coordinates = `${bareCoord[1]}, ${bareCoord[2]}`;
      }
    }
  }

  if (posts.length === 0) {
    warnings.push("Hech qanday post topilmadi. Formatni tekshiring (masalan: ## Tuman, ### Post, - Kamera-1: 192.168.1.10).");
  }

  return {
    districts,
    posts: posts.map(({ deviceCount, ...rest }) => rest),
    devices,
    warnings
  };
}
