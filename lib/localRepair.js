'use strict';

const { jsonrepair } = require('jsonrepair');

function stripThinkingBlocks(text) {
  let stripped = false;
  let out = text.replace(/<(think|thought|thinking)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi, () => {
    stripped = true;
    return '';
  });

  if (/^\s*<(think|thought|thinking)(?:\s[^>]*)?>/i.test(out)) {
    const closeIdx = Math.max(
      out.lastIndexOf('</think>'),
      out.lastIndexOf('</thought>'),
      out.lastIndexOf('</thinking>')
    );
    if (closeIdx !== -1) {
      const gt = out.indexOf('>', closeIdx);
      out = out.slice(gt + 1);
      stripped = true;
    }
  }

  return { text: out.trim(), stripped };
}

function stripMarkdownFences(text) {
  let current = text.trim();
  let stripped = false;

  for (let pass = 0; pass < 3; pass++) {
    // Never hunt inside an already-unwrapped JSON structure (protects ``` inside string values)
    if (current.startsWith('{') || current.startsWith('[')) {
      break;
    }

    // 1. Fully wrapped fence block: ```json\n...\n```
    const wrapped = current.match(/^```[ \t]*[a-zA-Z0-9_-]*[ \t]*(?:\r?\n|\s)([\s\S]*?)\s*```$/);
    if (wrapped && wrapped[1] !== undefined) {
      current = wrapped[1].trim();
      stripped = true;
      continue;
    }

    // 2. Fence block surrounded by conversational prose
    const openMatch = current.match(/(?:^|\r?\n)[ \t]*```[ \t]*[a-zA-Z0-9_-]*[ \t]*(?:\r?\n|$)/);
    if (openMatch && openMatch.index !== undefined) {
      const innerStart = openMatch.index + openMatch[0].length;
      const afterOpen = current.slice(innerStart);

      // Prefer a standalone closing fence line so inner ``` inside JSON strings stay intact
      const standaloneClose = afterOpen.match(/(?:^|\r?\n)[ \t]*```[ \t]*(?:\r?\n|$)/);
      if (standaloneClose && standaloneClose.index !== undefined) {
        current = afterOpen.slice(0, standaloneClose.index).trim();
      } else {
        const inlineClose = afterOpen.lastIndexOf('```');
        current = (inlineClose !== -1 ? afterOpen.slice(0, inlineClose) : afterOpen).trim();
      }
      stripped = true;
      continue;
    }

    // 3. Inline single-line fence fallback: Here is it: ```json {"a":1} ```
    const idx = current.indexOf('```');
    if (idx !== -1) {
      const after = current.slice(idx);
      const inlineOpen = after.match(/^```[ \t]*[a-zA-Z0-9_-]*[ \t]*/);
      if (inlineOpen) {
        const inner = after.slice(inlineOpen[0].length);
        const closeIdx = inner.lastIndexOf('```');
        current = (closeIdx !== -1 ? inner.slice(0, closeIdx) : inner).trim();
        stripped = true;
        continue;
      }
    }

    break;
  }

  return { text: current, stripped };
}

// String-aware comment stripper: preserves "https://..." and ignores English contractions in prose (e.g. "Here's")
function stripCommentsSafely(text) {
  let out = '';
  let inString = false;
  let quoteChar = '';
  let escaped = false;
  let changed = false;
  let braceDepth = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    const prev = i > 0 ? text[i - 1] : '';

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quoteChar) {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      quoteChar = '"';
      out += ch;
      continue;
    }

    // Only treat single quote as string delimiter inside JSON structures when not part of a word (e.g. "Here's")
    if (ch === "'" && braceDepth > 0 && !/[a-zA-Z0-9_]/.test(prev)) {
      inString = true;
      quoteChar = "'";
      out += ch;
      continue;
    }

    if (ch === '{' || ch === '[') braceDepth++;
    else if ((ch === '}' || ch === ']') && braceDepth > 0) braceDepth--;

    if (ch === '/' && next === '/') {
      changed = true;
      i += 2;
      while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++;
      if (i < text.length) out += text[i];
      continue;
    }

    if (ch === '/' && next === '*') {
      changed = true;
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i += 1;
      continue;
    }

    out += ch;
  }

  return { text: out, changed };
}

function escapeNestedQuotes(str) {
  return str.split('\n').map(line => {
    if ((line.match(/"\s*:/g) || []).length > 1) {
      return line;
    }

    const colonIndex = line.indexOf(':');
    if (colonIndex === -1) return line;

    // Ensure the left side actually looks like a JSON/JS property key
    const keyPart = line.substring(0, colonIndex).trim();
    const looksLikeKey = /^"[^"]+"$/.test(keyPart) || /^[a-zA-Z_$][a-zA-Z0-9_$-]*$/.test(keyPart);
    if (!looksLikeKey) return line;

    const valuePart = line.substring(colonIndex + 1).trim();
    if (!valuePart.startsWith('"')) return line;

    let endQuoteIndex = valuePart.lastIndexOf('"');
    if (valuePart.endsWith(',') || valuePart.endsWith('}') || valuePart.endsWith(']')) {
      const trailing = valuePart.match(/"\s*[,}\]]*$/);
      if (trailing) {
        endQuoteIndex = valuePart.length - trailing[0].length;
      }
    }

    if (endQuoteIndex > 0) {
      const stringContent = valuePart.substring(1, endQuoteIndex);
      let cleanContent = '';
      let escaped = false;

      for (let i = 0; i < stringContent.length; i++) {
        const ch = stringContent[i];
        if (escaped) {
          cleanContent += ch;
          escaped = false;
          continue;
        }
        if (ch === '\\') {
          cleanContent += ch;
          escaped = true;
          continue;
        }
        if (ch === '"') {
          cleanContent += '\\"';
        } else {
          cleanContent += ch;
        }
      }

      return line.substring(0, colonIndex + 1) + ' "' + cleanContent + '"' + valuePart.substring(endQuoteIndex + 1);
    }

    return line;
  }).join('\n');
}

function extractBalancedBlocks(text) {
  const blocks = [];

  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{' || text[i] === '[') {
      const openChar = text[i];
      const closeChar = openChar === '{' ? '}' : ']';
      let depth = 0;
      let inString = false;
      let quoteChar = '';
      let escaped = false;

      for (let j = i; j < text.length; j++) {
        const ch = text[j];
        const prev = j > i ? text[j - 1] : '';

        if (inString) {
          if (escaped) {
            escaped = false;
          } else if (ch === '\\') {
            escaped = true;
          } else if (ch === quoteChar) {
            inString = false;
          }
          continue;
        }

        if (ch === '"') {
          inString = true;
          quoteChar = '"';
          continue;
        }
        if (ch === "'" && !/[a-zA-Z0-9_]/.test(prev)) {
          inString = true;
          quoteChar = "'";
          continue;
        }

        if (ch === openChar) depth++;
        else if (ch === closeChar) depth--;

        if (depth === 0) {
          blocks.push(text.slice(i, j + 1));
          break;
        }
      }
    }
  }

  return blocks.sort((a, b) => b.length - a.length);
}

function findFirstStructuralIndex(text) {
  const firstCurly = text.indexOf('{');
  const firstSquare = text.indexOf('[');
  if (firstCurly === -1 && firstSquare === -1) return -1;
  if (firstCurly === -1) return firstSquare;
  if (firstSquare === -1) return firstCurly;
  return Math.min(firstCurly, firstSquare);
}

function extractFirstToLastSubstring(text) {
  const start = findFirstStructuralIndex(text);
  if (start === -1) return null;

  const closeChar = text[start] === '[' ? ']' : '}';
  const end = text.lastIndexOf(closeChar);
  if (end > start) {
    return text.slice(start, end + 1);
  }
  return null;
}

function analyzeTruncation(text) {
  const firstOpen = findFirstStructuralIndex(text);
  if (firstOpen === -1) {
    return { isTruncated: false, cutMidToken: false, unclosedPath: null };
  }

  const stack = [];
  let inString = false;
  let escaped = false;
  let currentKey = '';
  let readingKey = false;
  let expectingValue = false;
  let lastClosedIndex = -1;
  let lastActiveIndex = firstOpen;

  for (let i = firstOpen; i < text.length; i++) {
    const ch = text[i];

    // If the root JSON closed and we're outside any structure, skip prose until another '{' or '['
    if (stack.length === 0 && !inString && lastClosedIndex !== -1 && ch !== '{' && ch !== '[') {
      continue;
    }

    lastActiveIndex = i;

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
        if (readingKey && stack.length > 0 && stack[stack.length - 1].type === 'object') {
          stack[stack.length - 1].lastKey = currentKey;
          readingKey = false;
        }
      } else if (readingKey) {
        currentKey += ch;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      const top = stack[stack.length - 1];
      if (top && top.type === 'object' && !expectingValue) {
        readingKey = true;
        currentKey = '';
      }
      continue;
    }

    if (ch === '{') {
      stack.push({ type: 'object', lastKey: null });
      expectingValue = false;
    } else if (ch === '[') {
      stack.push({ type: 'array', index: 0 });
      expectingValue = false;
    } else if (ch === '}') {
      if (stack.length > 0 && stack[stack.length - 1].type === 'object') {
        stack.pop();
        if (stack.length === 0) lastClosedIndex = i;
      }
      expectingValue = false;
    } else if (ch === ']') {
      if (stack.length > 0 && stack[stack.length - 1].type === 'array') {
        stack.pop();
        if (stack.length === 0) lastClosedIndex = i;
      }
      expectingValue = false;
    } else if (ch === ':') {
      expectingValue = true;
    } else if (ch === ',') {
      expectingValue = false;
      const top = stack[stack.length - 1];
      if (top && top.type === 'array') top.index += 1;
    }
  }

  const activeTail = text.slice(firstOpen, lastActiveIndex + 1).trimEnd();
  const lastChar = activeTail[activeTail.length - 1] || '';
  const isTruncated = stack.length > 0 || inString || lastChar === ',' || lastChar === ':';
  const cutMidToken = isTruncated && (inString || lastChar === ':' || /[^,}\]\s"\d]$/.test(activeTail));

  let unclosedPath = null;
  if (stack.length > 0) {
    const parts = [];
    for (const frame of stack) {
      if (frame.type === 'object' && frame.lastKey) {
        parts.push(parts.length === 0 ? frame.lastKey : `.${frame.lastKey}`);
      } else if (frame.type === 'array') {
        parts.push(`[${frame.index}]`);
      }
    }
    unclosedPath = parts.join('') || 'root';
  }

  return { isTruncated, cutMidToken, unclosedPath };
}

function collectRecoveredKeys(data) {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return Object.keys(data).slice(0, 50);
  }
  if (Array.isArray(data) && data[0] && typeof data[0] === 'object' && !Array.isArray(data[0])) {
    return Object.keys(data[0]).slice(0, 50);
  }
  return [];
}

function tryJsonParseOnly(candidate) {
  try {
    return { ok: true, data: JSON.parse(candidate), method: 'parse' };
  } catch (_) {
    return { ok: false };
  }
}

function tryJsonRepairAndParse(candidate) {
  const direct = tryJsonParseOnly(candidate);
  if (direct.ok) return direct;

  try {
    const repaired = jsonrepair(candidate);
    return { ok: true, data: JSON.parse(repaired), method: 'jsonrepair' };
  } catch (_) {}

  return { ok: false };
}

function isCoercedProseArray(trimmedSource, parsedData) {
  if (trimmedSource.startsWith('{') && Array.isArray(parsedData)) {
    return true;
  }
  if (trimmedSource.startsWith('[') && !trimmedSource.endsWith(']') && Array.isArray(parsedData)) {
    // Guard against "[1, 2] trailing prose" turning into [[1, 2], "trailing prose"]
    if (
      parsedData.length === 2 &&
      Array.isArray(parsedData[0]) &&
      typeof parsedData[1] === 'string'
    ) {
      return true;
    }
  }
  return false;
}

function runLocalStages(rawInput, { allowMidTokenAstRepair = false } = {}) {
  const trimmed = rawInput.trim();
  const stageTrace = [];
  let lastError = 'Invalid JSON';

  // Stage 0: Native JSON.parse
  try {
    const parsed = JSON.parse(trimmed);
    stageTrace.push({ stage: 'native', status: 'passed', detail: 'Direct JSON.parse() succeeded.' });
    return {
      success: true,
      repaired: false,
      repairType: 'native',
      stage: 'native',
      reason: 'Input was already valid JSON.',
      warning: null,
      data: parsed,
      stageTrace,
      diagnostics: {
        stripped_thinking_tokens: false,
        stripped_markdown_fences: false,
        stripped_comments: false,
        truncated: false,
        unclosed_path: null,
        recovered_keys: collectRecoveredKeys(parsed)
      }
    };
  } catch (err) {
    lastError = err.message;
    stageTrace.push({ stage: 'native', status: 'failed', detail: err.message });
  }

  // Stage 1: LLM Pre-Sanitization
  const thinkRes = stripThinkingBlocks(trimmed);
  const fenceRes = stripMarkdownFences(thinkRes.text);
  const commentRes = stripCommentsSafely(fenceRes.text);

  const cleaned = commentRes.text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .trim();

  const diagnosticsBase = {
    stripped_thinking_tokens: thinkRes.stripped,
    stripped_markdown_fences: fenceRes.stripped,
    stripped_comments: commentRes.changed
  };

  try {
    const parsed = JSON.parse(cleaned);
    const changes = [];
    if (thinkRes.stripped) changes.push('stripped thinking tags');
    if (fenceRes.stripped) changes.push('stripped markdown fences');
    if (commentRes.changed) changes.push('stripped comments');
    const detail = changes.length
      ? `Parsed cleanly after sanitization (${changes.join(', ')}).`
      : 'Parsed cleanly after quote/whitespace normalization.';

    stageTrace.push({ stage: 'sanitized', status: 'passed', detail });
    return {
      success: true,
      repaired: true,
      repairType: 'sanitized',
      stage: 'sanitized',
      reason: detail,
      warning: null,
      data: parsed,
      stageTrace,
      diagnostics: {
        ...diagnosticsBase,
        truncated: false,
        unclosed_path: null,
        recovered_keys: collectRecoveredKeys(parsed)
      }
    };
  } catch (err) {
    lastError = err.message;
  }

  const escapedQuotesCandidate = escapeNestedQuotes(cleaned).trim();
  if (escapedQuotesCandidate !== cleaned) {
    try {
      const parsed = JSON.parse(escapedQuotesCandidate);
      const detail = 'Escaped unescaped nested double quotes inside string values.';
      stageTrace.push({ stage: 'sanitized', status: 'passed', detail });
      return {
        success: true,
        repaired: true,
        repairType: 'sanitized',
        stage: 'sanitized',
        reason: detail,
        warning: null,
        data: parsed,
        stageTrace,
        diagnostics: {
          ...diagnosticsBase,
          truncated: false,
          unclosed_path: null,
          recovered_keys: collectRecoveredKeys(parsed)
        }
      };
    } catch (err) {
      lastError = err.message;
    }
  }

  stageTrace.push({
    stage: 'sanitized',
    status: 'failed',
    detail: `Sanitization did not yield valid JSON (${lastError}).`
  });

  // Stage 3: Truncation Analysis before AST Repair
  const truncationInfo = analyzeTruncation(cleaned);

  // Stage 2: Deterministic AST Repair (jsonrepair + balanced block extraction)
  if (truncationInfo.cutMidToken && !allowMidTokenAstRepair) {
    stageTrace.push({
      stage: 'ast_patch',
      status: 'skipped',
      detail: `Detected mid-token truncation at "${truncationInfo.unclosedPath || 'root'}"; escalating to AI repair to discard incomplete tail cleanly.`
    });
    return {
      success: false,
      cleanedInput: cleaned,
      lastError,
      truncationInfo,
      diagnosticsBase,
      stageTrace
    };
  }

  // 2a. Direct AST patch ONLY when candidate starts directly with '{' or '['
  const trimmedCandidate = escapedQuotesCandidate.trim();
  const startsWithBrackets = trimmedCandidate.startsWith('{') || trimmedCandidate.startsWith('[');

  if (startsWithBrackets) {
    const directAst = tryJsonRepairAndParse(escapedQuotesCandidate);
    if (directAst.ok && !isCoercedProseArray(trimmedCandidate, directAst.data)) {
      const detail = truncationInfo.isTruncated
        ? `Closed unclosed trailing brackets at "${truncationInfo.unclosedPath || 'root'}" via jsonrepair.`
        : 'Repaired structural syntax via jsonrepair AST patching.';
      stageTrace.push({ stage: 'ast_patch', status: 'passed', detail });
      return {
        success: true,
        repaired: true,
        repairType: 'ast_patch',
        stage: 'ast_patch',
        reason: detail,
        warning: truncationInfo.isTruncated ? 'TOKEN_EXHAUSTION_TRUNCATED' : null,
        data: directAst.data,
        stageTrace,
        diagnostics: {
          ...diagnosticsBase,
          truncated: truncationInfo.isTruncated,
          unclosed_path: truncationInfo.unclosedPath,
          recovered_keys: collectRecoveredKeys(directAst.data)
        }
      };
    }
  }

  // 2b. Two-pass balanced block extraction from surrounding prose (only when NOT truncated)
  if (!truncationInfo.isTruncated) {
    const blocks = extractBalancedBlocks(cleaned);

    // Pass 1: Prefer strictly valid JSON blocks over prose blocks that happen to use { ... }
    for (const block of blocks) {
      const strictRes = tryJsonParseOnly(block);
      if (strictRes.ok) {
        const detail = 'Extracted longest valid balanced JSON block from surrounding text.';
        stageTrace.push({ stage: 'ast_patch', status: 'passed', detail });
        return {
          success: true,
          repaired: true,
          repairType: 'ast_patch',
          stage: 'ast_patch',
          reason: detail,
          warning: null,
          data: strictRes.data,
          stageTrace,
          diagnostics: {
            ...diagnosticsBase,
            truncated: false,
            unclosed_path: null,
            recovered_keys: collectRecoveredKeys(strictRes.data)
          }
        };
      }
    }

    // Pass 2: Repair isolated balanced blocks via jsonrepair (and nested-quote escaping)
    for (const block of blocks) {
      const escapedBlock = escapeNestedQuotes(block);
      let blockRes = escapedBlock !== block ? tryJsonRepairAndParse(escapedBlock) : { ok: false };
      if (!blockRes.ok) {
        blockRes = tryJsonRepairAndParse(block);
      }

      if (blockRes.ok && !isCoercedProseArray(block.trim(), blockRes.data)) {
        const detail = 'Extracted and repaired longest balanced JSON block from surrounding text.';
        stageTrace.push({ stage: 'ast_patch', status: 'passed', detail });
        return {
          success: true,
          repaired: true,
          repairType: 'ast_patch',
          stage: 'ast_patch',
          reason: detail,
          warning: null,
          data: blockRes.data,
          stageTrace,
          diagnostics: {
            ...diagnosticsBase,
            truncated: false,
            unclosed_path: null,
            recovered_keys: collectRecoveredKeys(blockRes.data)
          }
        };
      }
    }
  }

  // 2c. First-to-last bracket span (or truncated tail slice from first structural bracket)
  const firstStructIdx = findFirstStructuralIndex(cleaned);
  if (firstStructIdx !== -1) {
    const candidates = [];
    const span = extractFirstToLastSubstring(cleaned);
    if (span) candidates.push(span);

    if (truncationInfo.isTruncated) {
      const tailSlice = cleaned.slice(firstStructIdx);
      if (tailSlice && tailSlice !== span) candidates.push(tailSlice);
    }

    for (const cand of candidates) {
      const candRes = tryJsonRepairAndParse(cand);
      if (candRes.ok && !isCoercedProseArray(cand.trim(), candRes.data)) {
        const detail = truncationInfo.isTruncated
          ? `Extracted bracket span and closed unclosed brackets at "${truncationInfo.unclosedPath || 'root'}" via jsonrepair.`
          : 'Extracted first-to-last bracket span and repaired via jsonrepair.';
        stageTrace.push({ stage: 'ast_patch', status: 'passed', detail });
        return {
          success: true,
          repaired: true,
          repairType: 'ast_patch',
          stage: 'ast_patch',
          reason: detail,
          warning: truncationInfo.isTruncated ? 'TOKEN_EXHAUSTION_TRUNCATED' : null,
          data: candRes.data,
          stageTrace,
          diagnostics: {
            ...diagnosticsBase,
            truncated: truncationInfo.isTruncated,
            unclosed_path: truncationInfo.unclosedPath,
            recovered_keys: collectRecoveredKeys(candRes.data)
          }
        };
      }
    }
  }

  stageTrace.push({
    stage: 'ast_patch',
    status: 'failed',
    detail: `Deterministic AST repair failed (${lastError}).`
  });

  return {
    success: false,
    cleanedInput: cleaned,
    lastError,
    truncationInfo,
    diagnosticsBase,
    stageTrace
  };
}

module.exports = { runLocalStages };