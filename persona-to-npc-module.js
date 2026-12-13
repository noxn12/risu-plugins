//@name persona_to_npc_module
//@display-name 페르소나 → NPC 모듈 변환기
//@api 3.0
//@version 1.2.1
//@update-url https://raw.githubusercontent.com/noxn12/risu-plugins/main/persona-to-npc-module.js
//@description 유저 페르소나와 페르소나 에셋 모듈을 연동해 NPC 모듈로 자동 변환하고, 원하는 채팅방에 즉시 적용합니다.

(() => {
  'use strict';

  const PLUGIN_ID = 'persona_to_npc_module';
  const STORAGE_KEY_LINKS = 'p2m_persona_asset_links_v1';
  const STORAGE_KEY_GENERATED = 'p2m_generated_modules_v1';
  const MODULE_MARKER_PREFIX = '[p2m:';

  // =========================================================================
  // 1. 순수 유틸리티 및 변환 로직 (외부 의존성 없음, 테스트 가능)
  // =========================================================================

  function safeClone(value) {
    if (value === undefined || value === null) return value;
    try {
      return JSON.parse(JSON.stringify(value));
    } catch (_) {
      return value;
    }
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeRegex(str) {
    return String(str ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function normalizeText(str) {
    return String(str ?? '')
      .toLowerCase()
      .replace(/[\s_\-\[\]\(\)\{\}]+/g, '');
  }

  function generateUuid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return 'p2m-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function getPersonaKey(persona, index) {
    if (persona && persona.id) {
      return 'id:' + String(persona.id);
    }
    const namePart = normalizeText(persona && persona.name ? persona.name : 'unnamed');
    return 'idx:' + index + ':' + namePart;
  }

  function makeSafeSlug(text) {
    const raw = String(text ?? '').trim();
    let hash = 0;
    for (let i = 0; i < raw.length; i++) {
      hash = ((hash << 5) - hash + raw.charCodeAt(i)) | 0;
    }
    const hex = (hash >>> 0).toString(36).slice(0, 6);
    const ascii = raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 14);
    return (ascii ? ascii + '_' : 'npc_') + hex;
  }

  function makeSafeTagName(name) {
    const cleaned = String(name ?? '')
      .replace(/[\[\]:\r\n<>"]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return cleaned || 'NPC';
  }

  function replaceUserPlaceholders(text, npcName) {
    const src = String(text ?? '');
    if (!src) return '';
    const target = String(npcName ?? '').trim() || 'NPC';
    return src
      .replace(/\{\{\s*user\s*\}\}/gi, target)
      .replace(/<\s*user\s*>/gi, target);
  }

  function countUserPlaceholders(text) {
    const src = String(text ?? '');
    const matches = src.match(/(\{\{\s*user\s*\}\}|<\s*user\s*>)/gi);
    return matches ? matches.length : 0;
  }

  /**
   * 에셋 출력식 로어북에서 "{{user}} 에셋 출력 금지" 및 "타 캐릭터 차단(단독 봇 전용)" 문구를 감지하고 제거
   * 반드시 replaceUserPlaceholders() 이전에 실행해야 함.
   */
  const USER_REF_RE = /(\{\{\s*user\s*\}\}|<\s*user\s*>|\bthe\s+user\b|유저|사용자|플레이어)/i;
  const EN_ASSET_VERB_RE =
    /\b(do\s+not|don't|never|avoid|forbid|prohibit|refrain\s+from|skip|omit|ignore|no)\b/i;
  const EN_ASSET_NOUN_RE =
    /\b(image|images|img|asset|assets|portrait|portraits|sprite|sprites|cg|emotion|emotions|expression|expressions|picture|pictures|photo|tag|tags|output|display|show|generate|render|print|insert|include|use)\b/i;
  const EN_MODAL_NEG_RE =
    /\b(must\s+not|should\s+not|shouldn't|cannot|can't|will\s+not|won't|may\s+not|not\s+allowed\s+to)\b/i;
  const EN_OTHER_CHAR_BLOCK_RE =
    /\b(?:do\s+not|don't|never|avoid)\s+(?:respond|reply|react|output|display|show|generate|render|apply|speak|talk|act)\b[^.\r\n]*\b(?:(?:characters?|npcs?|people|anyone|others?)\s+other\s+than|(?:any\s+)?other\s+(?:characters?|npcs?))\b/i;
  const KO_NEG_RE =
    /(출력|표시|생성|사용|삽입|노출|적용)(하지\s*마|하지\s*말|금지|안\s*함|안\s*됨|불가|않|말\s*것)|(에셋|이미지|표정|태그|사진|초상화|일러스트).*(금지|출력\s*안|표시\s*안|사용\s*안|없음|생략)/i;
  const KO_OTHER_CHAR_BLOCK_RE =
    /(?:이외의|외의|말고)\s*(?:다른\s*)?(?:캐릭터|인물|등장인물)(?:에게는|에게|한테는|한테|은|는|을|를)?\s*(?:응답|반응|대답|출력|표시|생성)(?:하지\s*마|하지\s*말|금지|안\s*함|불가|않|말\s*것)/i;
  const INLINE_EXCLUSION_RE =
    /(?:,\s*|\s+)(?:not\s+for\s+|except\s+for\s+|except\s+|excluding\s+|other\s+than\s+|but\s+not\s+|not\s+)(?:\{\{\s*user\s*\}\}|<\s*user\s*>|\bthe\s+user\b)(?:'s\b[^.,;\r\n]*)?/gi;
  const KO_INLINE_EXCLUSION_RE =
    /(?:\(\s*)?(?:,\s*|\s+)?(?:\{\{\s*user\s*\}\}|<\s*user\s*>|유저|사용자|플레이어)(?:는|은|의|를|을)?\s*(?:제외(?:하고|함)?|빼고)(?:\s*\))?/gi;

  function hasBlockerCandidate(text) {
    return (
      USER_REF_RE.test(text) ||
      EN_OTHER_CHAR_BLOCK_RE.test(text) ||
      KO_OTHER_CHAR_BLOCK_RE.test(text)
    );
  }

  function isUserAssetBlockerSentence(sentence) {
    const s = String(sentence ?? '').trim();
    if (!s) return false;

    // 타 캐릭터 응답/출력 차단 문구 (예: "Do not respond to characters other than sabimei.")
    if (EN_OTHER_CHAR_BLOCK_RE.test(s) || KO_OTHER_CHAR_BLOCK_RE.test(s)) {
      return true;
    }

    if (!USER_REF_RE.test(s)) return false;

    // 한국어 금지 문구
    if (KO_NEG_RE.test(s)) return true;

    // 영어 금지 문구: 부정 표현 + 이미지/에셋/출력 관련 키워드 동시 존재
    if (EN_ASSET_NOUN_RE.test(s) && (EN_ASSET_VERB_RE.test(s) || EN_MODAL_NEG_RE.test(s))) {
      return true;
    }

    // "Exclude {{user}}" / "Ignore {{user}}" / "No {{user}}" 단독 규칙
    if (/^(?:[-*•\d.)\s]*)(?:do\s+not|don't|never|exclude|skip|omit|ignore|no)\b[^.\r\n]*(\{\{\s*user\s*\}\}|<\s*user\s*>|\bthe\s+user\b)/i.test(s)) {
      return true;
    }

    return false;
  }

  function stripUserAssetBlockers(text) {
    const src = String(text ?? '');
    if (!src) return { text: '', removed: [] };

    const lines = src.split(/\r?\n/);
    const outLines = [];
    const removed = [];

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !hasBlockerCandidate(trimmed)) {
        outLines.push(line);
        continue;
      }

      // 1) 꼬리 제외 절(", not {{user}}", "except {{user}}", "유저 제외")만 붙은 문장은 해당 절만 도려냄
      let working = line;
      let strippedInline = false;

      const inlineMatches = [
        ...(working.match(INLINE_EXCLUSION_RE) || []),
        ...(working.match(KO_INLINE_EXCLUSION_RE) || []),
      ];

      // 전체 줄이 금지 문구 자체인지 먼저 판단 (예: "- Do not output for {{user}}.")
      // 문장이 여러 개 붙어 있는 경우 문장 단위로 쪼개서 금지 문장만 제거 (lookbehind 미사용으로 호환성 확보)
      const sentenceParts = (working.match(/[^.!?]+(?:[.!?]+|$)/g) || [working])
        .map((p) => p.trim())
        .filter(Boolean);
      if (sentenceParts.length > 1) {
        const keptParts = [];
        for (const part of sentenceParts) {
          if (isUserAssetBlockerSentence(part)) {
            removed.push(part.trim());
          } else {
            let cleanedPart = part;
            const partInline = [
              ...(cleanedPart.match(INLINE_EXCLUSION_RE) || []),
              ...(cleanedPart.match(KO_INLINE_EXCLUSION_RE) || []),
            ];
            if (partInline.length > 0) {
              cleanedPart = cleanedPart
                .replace(INLINE_EXCLUSION_RE, '')
                .replace(KO_INLINE_EXCLUSION_RE, '')
                .replace(/\s{2,}/g, ' ')
                .trim();
              partInline.forEach((m) => removed.push(m.trim()));
            }
            if (cleanedPart) keptParts.push(cleanedPart);
          }
        }
        if (keptParts.length > 0) {
          outLines.push(keptParts.join(' '));
        }
        continue;
      }

      if (isUserAssetBlockerSentence(trimmed)) {
        removed.push(trimmed);
        continue;
      }

      if (inlineMatches.length > 0) {
        working = working
          .replace(INLINE_EXCLUSION_RE, '')
          .replace(KO_INLINE_EXCLUSION_RE, '')
          .replace(/\s{2,}/g, ' ')
          .trimEnd();
        inlineMatches.forEach((m) => removed.push(m.trim()));
        strippedInline = true;
      }

      if (!strippedInline || working.trim()) {
        outLines.push(working);
      }
    }

    const cleanedText = outLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return { text: cleanedText, removed };
  }

  function scanAssetModuleUserBlockers(assetModule) {
    if (!assetModule || !Array.isArray(assetModule.lorebook)) {
      return { totalCount: 0, items: [] };
    }
    const items = [];
    for (let i = 0; i < assetModule.lorebook.length; i++) {
      const entry = assetModule.lorebook[i];
      if (!entry || typeof entry.content !== 'string') continue;
      const res = stripUserAssetBlockers(entry.content);
      if (res.removed.length > 0) {
        items.push({
          loreComment: entry.comment || `로어북 #${i + 1}`,
          snippets: res.removed,
        });
      }
    }
    const totalCount = items.reduce((acc, it) => acc + it.snippets.length, 0);
    return { totalCount, items };
  }

  const EXT_OPT_RE_STR = '(?:\\.(?:png|jpe?g|webp|gif|avif))?';
  const WILDCARD_GROUP_RE = /\((?:\.\*\??|\.\+\??|\[\^[^\]]+\][+*]\??)\)/;
  const NSFW_ASSET_NAME_RE =
    /\b(sex|cum|cumshot|bondage|choking|blowjob|fellatio|oral|paizuri|titjob|boobjob|handjob|footjob|anal|vaginal|masturbat\w*|orgasm|climax|ahegao|creampie|bukkake|nude|naked|nsfw|hentai|bdsm|spank\w*|grop\w*|nipple\w*|pussy|cock|dick|penis|cunnilingus|fingering|penetration|cowgirl|doggy|missionary|mating|rape|molest\w*|tentacle\w*|undress\w*|strip\w*|intercrural|thighjob|deepthroat|gagging|lewd|erotic|explicit|fuck\w*|suck\w*|lick\w*)\b|(야스|섹스|정액|질내|사정|자위|절정|아헤가오|펠라|파이즈리|애널|알몸|나체|노출|결박|본디지|수치|애무|삽입)/i;
  const VARIETY_PUSH_CLAUSE_RE =
    /(?:,?\s*and\s+)?it'?s\s+better\s+to\s+have\s+variety\s+than\s+to\s+repeat\s+images[^.\r\n]*\.?/gi;

  function classifyAssetNames(names) {
    const sfw = [];
    const nsfw = [];
    for (const name of names || []) {
      const s = String(name || '').trim();
      if (!s) continue;
      if (NSFW_ASSET_NAME_RE.test(s)) nsfw.push(s);
      else sfw.push(s);
    }
    return { sfw, nsfw };
  }

  function buildStrictSceneMatchRule(npcName) {
    return [
      `[Strict Scene-Matching Rules for ${npcName}'s Images]`,
      `- Scene accuracy STRICTLY overrides variety. Repeating the best-fitting image is MUCH better than picking a mismatched one.`,
      `- During NSFW / explicit sexual scenes: ONLY select NSFW/explicit action, pose, or climax images that match the exact ongoing physical act. Do NOT mix in casual SFW emotion/daily images while an explicit act is happening.`,
      `- During SFW / casual / non-sexual scenes: ONLY select SFW emotion/daily images. NEVER output NSFW images during normal conversation.`,
    ].join('\n');
  }

  function applyStrictSceneRuleToLore(content, npcName) {
    const src = String(content || '');
    if (!src) return src;
    // 억지 다양성("better to have variety than to repeat images") 문구 완화 (줄바꿈 보존)
    let cleaned = src.replace(VARIETY_PUSH_CLAUSE_RE, '').replace(/[ \t]{2,}/g, ' ');
    // 이미 규칙이 붙어있지 않은 경우에만 추가
    if (!cleaned.includes('[Strict Scene-Matching Rules')) {
      cleaned = cleaned.trimEnd() + '\n\n' + buildStrictSceneMatchRule(npcName);
    }
    return cleaned.trim();
  }

  function isLikelyAssetGuideLore(entry) {
    if (!entry || typeof entry.content !== 'string') return false;
    return /\b(image|img|asset|command|keyword|sprite|portrait|emotion)\b|(에셋|이미지|출력|명령어|키워드)/i.test(
      entry.content
    );
  }

  /**
   * 실제 등록된 에셋 이름 목록으로 정규식 화이트리스트 패턴 생성 (긴 이름 우선 매칭)
   */
  function buildAssetWhitelistGroup(names) {
    const unique = Array.from(
      new Set(
        (names || [])
          .map((n) => String(n || '').trim())
          .filter(Boolean)
      )
    );
    if (unique.length === 0) return '';
    unique.sort((a, b) => b.length - a.length);
    const pattern = unique.map((n) => escapeRegex(n)).join('|');
    // 극단적으로 거대한 패턴(40KB 초과)은 안전을 위해 건너뜀
    if (pattern.length > 40000) return '';
    return pattern;
  }

  /**
   * preserve 모드의 editdisplay 정규식을 분석해:
   * - 실제 존재하는 에셋 이름만 렌더링 (접두사 중복 및 .png/.webp 확장자 자동 보정)
   * - 목록에 없는 가짜 키워드(예: <img cmd="friction">)는 빈 박스 대신 숨김 처리
   */
  function hardenPreserveAssetRegex(scripts, assetList) {
    if (!Array.isArray(scripts) || scripts.length === 0 || !Array.isArray(assetList) || assetList.length === 0) {
      return { scripts: scripts || [], hardenedCount: 0 };
    }

    const assetNames = assetList
      .map((a) => (Array.isArray(a) && a[0] ? String(a[0]).trim() : ''))
      .filter(Boolean);
    if (assetNames.length === 0) {
      return { scripts, hardenedCount: 0 };
    }

    const outScripts = [];
    let hardenedCount = 0;

    for (const script of scripts) {
      if (
        !script ||
        script.type !== 'editdisplay' ||
        typeof script.in !== 'string' ||
        typeof script.out !== 'string'
      ) {
        outScripts.push(script);
        continue;
      }

      // out에서 {{raw::접두사$1}} 또는 {{img::접두사$1}} / {{image::접두사$1}} 패턴 감지
      const cbsMatch = script.out.match(/\{\{(?:raw|img|image)::([^{}$]*)\$1\}\}/i);
      const wildcardMatch = script.in.match(WILDCARD_GROUP_RE);

      if (!cbsMatch || !wildcardMatch) {
        outScripts.push(script);
        continue;
      }

      const prefix = cbsMatch[1] || '';
      let validKeywords = [];

      if (prefix) {
        const prefixLower = prefix.toLowerCase();
        for (const name of assetNames) {
          if (name.toLowerCase().startsWith(prefixLower)) {
            const stripped = name.slice(prefix.length);
            if (stripped) validKeywords.push(stripped);
          }
        }
      } else {
        validKeywords = assetNames.slice();
      }

      const whitelist = buildAssetWhitelistGroup(validKeywords);
      if (!whitelist) {
        outScripts.push(script);
        continue;
      }

      // 접두사 중복(예: Sabimei.angry) 및 확장자(.png 등) 허용하면서 $1에는 순수 키워드만 캡처
      const optionalPrefix = prefix ? `(?:${escapeRegex(prefix)})?` : '';
      const hardenedIn = script.in.replace(
        WILDCARD_GROUP_RE,
        `\\s*${optionalPrefix}(${whitelist})${EXT_OPT_RE_STR}\\s*`
      );

      // 1) 실제 존재하는 에셋만 원본 OUT으로 렌더링
      outScripts.push({
        ...script,
        in: hardenedIn,
        flag: script.flag ? (script.flag.includes('i') ? script.flag : script.flag + 'i') : 'gi',
        ableFlag: true,
      });

      // 2) 목록에 없는 가짜 에셋 태그는 빈 박스 대신 깔끔하게 제거
      outScripts.push({
        comment: `[빈 에셋 숨김] ${script.comment || 'NPC Asset'}`,
        in: script.in,
        out: '',
        type: 'editdisplay',
        flag: script.flag || 'gi',
        ableFlag: true,
      });

      hardenedCount++;
    }

    return { scripts: outScripts, hardenedCount };
  }

  function inferExtension(pathOrExt) {
    const s = String(pathOrExt ?? '').trim();
    if (!s) return 'png';
    const dotIdx = s.lastIndexOf('.');
    if (dotIdx !== -1 && dotIdx < s.length - 1) {
      const ext = s.slice(dotIdx + 1).toLowerCase().replace(/[^a-z0-9]/g, '');
      if (ext && ext.length <= 6) return ext;
    }
    const cleaned = s.toLowerCase().replace(/[^a-z0-9]/g, '');
    return cleaned && cleaned.length <= 6 ? cleaned : 'png';
  }

  function isGeneratedNpcModule(mod) {
    if (!mod) return false;
    return typeof mod.description === 'string' && mod.description.includes(MODULE_MARKER_PREFIX);
  }

  /**
   * 페르소나에 가장 잘 맞는 기존 에셋 모듈을 자동 탐색
   * 1순위: 이전에 사용자가 연동해 둔 기록
   * 2순위: 생성된 NPC 모듈이 아니면서 이름 매칭 + 에셋 보유 점수 최고
   */
  function findBestAssetModule(persona, personaKey, modules, savedLinks) {
    const list = Array.isArray(modules) ? modules : [];

    // 1순위: 저장된 연동 기록
    const linkedId = savedLinks && savedLinks[personaKey];
    if (linkedId) {
      const found = list.find((m) => m && m.id === linkedId);
      if (found) {
        return { moduleId: found.id, reason: 'saved' };
      }
    }

    const pNorm = normalizeText(persona && persona.name);
    if (!pNorm) return { moduleId: '', reason: 'none' };

    let best = null;
    let bestScore = 0;

    for (const mod of list) {
      if (!mod || !mod.id || isGeneratedNpcModule(mod)) continue;
      const mNorm = normalizeText(mod.name);
      if (!mNorm) continue;

      let score = 0;
      if (mNorm === pNorm) score += 100;
      else if (mNorm.includes(pNorm)) score += 70;
      else if (pNorm.includes(mNorm) && mNorm.length >= 2) score += 50;

      if (score === 0) continue;

      const assetCount = Array.isArray(mod.assets) ? mod.assets.length : 0;
      const hasRegex = Array.isArray(mod.regex) && mod.regex.length > 0;
      const hasLore = Array.isArray(mod.lorebook) && mod.lorebook.length > 0;
      if (assetCount > 0) score += 30;
      if (hasRegex) score += 10;
      if (hasLore) score += 5;

      if (score > bestScore) {
        bestScore = score;
        best = mod;
      }
    }

    if (best) {
      return { moduleId: best.id, reason: 'name_match' };
    }
    return { moduleId: '', reason: 'none' };
  }

  /**
   * 연동된 에셋 모듈의 특성을 분석해 권장 출력 모드 판단
   */
  function inspectAssetModule(assetModule) {
    if (!assetModule) {
      return {
        assetCount: 0,
        loreCount: 0,
        regexCount: 0,
        hasCss: false,
        hasTrigger: false,
        hasCjs: false,
        assetNames: [],
        recommendedMode: 'npc_safe',
      };
    }

    const assets = Array.isArray(assetModule.assets) ? assetModule.assets : [];
    const lorebook = Array.isArray(assetModule.lorebook) ? assetModule.lorebook : [];
    const regex = Array.isArray(assetModule.regex) ? assetModule.regex : [];
    const trigger = Array.isArray(assetModule.trigger) ? assetModule.trigger : [];
    const hasCss = Boolean(assetModule.backgroundEmbedding && String(assetModule.backgroundEmbedding).trim());
    const hasCjs = Boolean(assetModule.cjs && String(assetModule.cjs).trim());
    const assetNames = assets
      .map((a) => (Array.isArray(a) && a[0] ? String(a[0]).trim() : ''))
      .filter(Boolean);

    // 기존 모듈에 정규식이나 출력용 로어북이 있으면 preserve, 에셋만 있으면 npc_safe 추천
    const recommendedMode = regex.length > 0 || lorebook.length > 0 ? 'preserve' : 'npc_safe';

    return {
      assetCount: assets.length,
      loreCount: lorebook.length,
      regexCount: regex.length,
      hasCss,
      hasTrigger: trigger.length > 0,
      hasCjs,
      assetNames,
      recommendedMode,
    };
  }

  function createLoreEntry({
    comment,
    content,
    key = '',
    secondkey = '',
    insertorder = 100,
    alwaysActive = true,
    selective = false,
  }) {
    return {
      key,
      secondkey,
      insertorder: Number.isFinite(Number(insertorder)) ? Number(insertorder) : 100,
      comment,
      content,
      mode: 'normal',
      alwaysActive: Boolean(alwaysActive),
      selective: Boolean(selective),
      extentions: {
        risu_case_sensitive: false,
      },
      activationPercent: 100,
      useRegex: false,
      bookVersion: 2,
    };
  }

  function buildNpcProfileLore(persona, options) {
    const npcName = String(persona.name || 'NPC').trim() || 'NPC';
    const rawPrompt = String(persona.personaPrompt || '').trim();
    const rawNote = String(persona.note || '').trim();

    const processedPrompt = options.replaceUser
      ? replaceUserPlaceholders(rawPrompt, npcName)
      : rawPrompt;
    const processedNote = options.replaceUser
      ? replaceUserPlaceholders(rawNote, npcName)
      : rawNote;

    const lines = [];
    if (options.addNpcGuard) {
      lines.push(`[NPC Character Profile: ${npcName}]`);
      lines.push(
        `Important: ${npcName} is an independent NPC character in this story, NOT {{user}}. Do not merge ${npcName}'s identity with {{user}}.`
      );
      lines.push('');
    }
    if (processedPrompt) {
      lines.push(processedPrompt);
    } else {
      lines.push(`Name: ${npcName}`);
    }
    if (options.includeNote && processedNote) {
      lines.push('');
      lines.push(`[Additional Character Note - ${npcName}]`);
      lines.push(processedNote);
    }

    const extraKeys = String(options.extraKeywords || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const keyList = Array.from(new Set([npcName, ...extraKeys])).join(', ');

    return createLoreEntry({
      comment: `[NPC 설정] ${npcName}`,
      content: lines.join('\n').trim(),
      key: options.alwaysActive ? '' : keyList,
      insertorder: options.insertOrder ?? 100,
      alwaysActive: options.alwaysActive !== false,
    });
  }

  /**
   * 페르소나 + 연동 에셋 모듈을 하나의 RisuModule(NPC 모듈)로 빌드
   */
  function buildNpcModule({ persona, personaKey, assetModule, existingModuleId, options }) {
    const npcName = String(persona.name || 'NPC').trim() || 'NPC';
    const moduleId = existingModuleId || generateUuid();
    const moduleName = String(options.moduleName || '').trim() || `[NPC] ${npcName}`;
    const info = inspectAssetModule(assetModule);

    const effectiveMode =
      options.assetOutputMode === 'auto'
        ? info.recommendedMode
        : options.assetOutputMode || 'npc_safe';

    const lorebook = [];
    const regex = [];
    const assets = [];
    let backgroundEmbedding = '';
    let trigger = [];
    let cjs = '';
    let lowLevelAccess = false;
    let strippedBlockerCount = 0;
    let hardenedRegexCount = 0;

    // 1) 페르소나 기본 설정 로어북 추가
    lorebook.push(buildNpcProfileLore(persona, options));

    // 2) 에셋 및 출력 방식 조립
    const sourceAssets =
      assetModule && Array.isArray(assetModule.assets)
        ? safeClone(assetModule.assets).filter((a) => Array.isArray(a) && a.length >= 2 && a[1])
        : [];

    // 페르소나 프로필 아이콘을 폴백 또는 추가 에셋으로 포함할지 처리
    const hasIcon = Boolean(persona.icon && String(persona.icon).trim());
    const shouldAddIcon =
      hasIcon && (options.includePersonaIcon || sourceAssets.length === 0);

    if (effectiveMode === 'preserve' && assetModule) {
      // 원본 에셋 모듈의 에셋·로어북·정규식·CSS·트리거 그대로 계승 (+ {{user}} 치환)
      for (const item of sourceAssets) {
        const aName = String(item[0] || '').trim();
        const aPath = String(item[1] || '').trim();
        const aExt = item[2] ? String(item[2]) : inferExtension(aPath);
        if (aName && aPath) {
          assets.push([aName, aPath, aExt]);
        }
      }
      if (shouldAddIcon) {
        const iconName = `${npcName}_portrait`;
        if (!assets.some((a) => a[0] === iconName)) {
          assets.push([iconName, String(persona.icon), inferExtension(persona.icon)]);
        }
      }

      if (Array.isArray(assetModule.lorebook)) {
        let appliedStrictScene = false;
        for (const entry of safeClone(assetModule.lorebook)) {
          if (!entry || typeof entry !== 'object') continue;
          // 1) 반드시 {{user}} 치환 전에 유저 출력 금지 및 타 캐릭터 차단 문구를 먼저 제거
          if (options.stripUserBlockers !== false && typeof entry.content === 'string') {
            const stripped = stripUserAssetBlockers(entry.content);
            entry.content = stripped.text;
            strippedBlockerCount += stripped.removed.length;
          }
          // 2) 남은 {{user}} 표기를 페르소나 이름으로 치환
          if (options.replaceUser) {
            if (typeof entry.content === 'string') {
              entry.content = replaceUserPlaceholders(entry.content, npcName);
            }
            if (typeof entry.key === 'string') {
              entry.key = replaceUserPlaceholders(entry.key, npcName);
            }
            if (typeof entry.secondkey === 'string') {
              entry.secondkey = replaceUserPlaceholders(entry.secondkey, npcName);
            }
          }
          // 3) 상황 일치 강화 (SFW/NSFW 분리 + 억지 다양성 제거)
          if (options.strictSceneMatch !== false && isLikelyAssetGuideLore(entry)) {
            entry.content = applyStrictSceneRuleToLore(entry.content, npcName);
            appliedStrictScene = true;
          }
          lorebook.push(entry);
        }
        // 에셋 출력 로어북을 못 찾았더라도 에셋이 있으면 규칙 로어북 1개 보강
        if (options.strictSceneMatch !== false && !appliedStrictScene && assets.length > 0) {
          lorebook.push(
            createLoreEntry({
              comment: `[NPC 에셋 상황 일치 규칙] ${npcName}`,
              content: buildStrictSceneMatchRule(npcName),
              key: '',
              insertorder: (Number(options.insertOrder) || 100) - 2,
              alwaysActive: options.alwaysActive !== false,
            })
          );
        }
      }

      if (Array.isArray(assetModule.regex)) {
        const clonedRegex = [];
        for (const script of safeClone(assetModule.regex)) {
          if (!script || typeof script !== 'object') continue;
          if (options.replaceUserInRegex && options.replaceUser) {
            if (typeof script.in === 'string') {
              script.in = replaceUserPlaceholders(script.in, npcName);
            }
            if (typeof script.out === 'string') {
              script.out = replaceUserPlaceholders(script.out, npcName);
            }
          }
          clonedRegex.push(script);
        }

        if (options.hideInvalidAssets !== false && assets.length > 0) {
          const hardened = hardenPreserveAssetRegex(clonedRegex, assets);
          regex.push(...hardened.scripts);
          hardenedRegexCount = hardened.hardenedCount;
        } else {
          regex.push(...clonedRegex);
        }
      }

      if (typeof assetModule.backgroundEmbedding === 'string') {
        backgroundEmbedding = assetModule.backgroundEmbedding;
      }
      if (Array.isArray(assetModule.trigger)) {
        trigger = safeClone(assetModule.trigger);
      }
      if (typeof assetModule.cjs === 'string') {
        cjs = assetModule.cjs;
      }
      if (assetModule.lowLevelAccess) {
        lowLevelAccess = true;
      }
    } else {
      // npc_safe 모드: 메인 봇과 절대 충돌하지 않는 NPC 전용 에셋 네임스페이스 & 출력식 자동 생성
      const slug = makeSafeSlug(npcName + '_' + moduleId.slice(0, 6));
      const assetPrefix = `p2m_${slug}_`;
      const tagName = makeSafeTagName(npcName);
      const seenAssetNames = new Set();
      const exposedAssetNames = [];

      const rawList = [...sourceAssets];
      if (shouldAddIcon) {
        rawList.push(['portrait', String(persona.icon), inferExtension(persona.icon)]);
      }

      for (const item of rawList) {
        const origName = String(item[0] || '').trim();
        const aPath = String(item[1] || '').trim();
        const aExt = item[2] ? String(item[2]) : inferExtension(aPath);
        if (!origName || !aPath) continue;
        const cleanName = origName.replace(/[\[\]\r\n]/g, '').trim();
        if (!cleanName || seenAssetNames.has(cleanName)) continue;
        seenAssetNames.add(cleanName);
        exposedAssetNames.push(cleanName);
        assets.push([assetPrefix + cleanName, aPath, aExt]);
      }

      if (exposedAssetNames.length > 0) {
        const maxHeight = Math.max(120, Math.min(900, Number(options.imageMaxHeight) || 420));
        const classified = classifyAssetNames(exposedAssetNames);
        const hasSplitGroups =
          options.strictSceneMatch !== false &&
          classified.sfw.length > 0 &&
          classified.nsfw.length > 0;

        // AI 출력 지시문 로어북 자동 생성 (SFW/NSFW 자동 분류 포함)
        const guideLines = [
          `[NPC Asset Display Rules for ${npcName}]`,
          `Whenever ${npcName} appears, speaks, or changes emotion/pose in the scene, output ONE matching image tag on its own line using the exact format:`,
          `[IMG:${tagName}:ASSET_NAME]`,
          '',
        ];

        if (hasSplitGroups) {
          guideLines.push(
            `Available SFW / Emotion & Daily ASSET_NAME values (use ONLY in normal / non-sexual scenes):`,
            classified.sfw.join(', '),
            '',
            `Available NSFW / Explicit Scene ASSET_NAME values (use ONLY during explicit sexual scenes; do NOT mix SFW emotion images during ongoing sexual acts):`,
            classified.nsfw.join(', '),
            ''
          );
        } else {
          guideLines.push(
            `Available ASSET_NAME values for ${npcName} (use ONLY names from this list):`,
            exposedAssetNames.join(', '),
            ''
          );
        }

        guideLines.push(
          `Rules:`,
          `- Replace ASSET_NAME with an exact entry from the list above.`,
          `- Example: [IMG:${tagName}:${exposedAssetNames[0]}]`,
          `- Never invent asset names not in the list.`,
          `- Only display ${npcName}'s image when ${npcName} is actively present in the scene.`
        );

        if (options.strictSceneMatch !== false) {
          guideLines.push('', buildStrictSceneMatchRule(npcName));
        }

        const extraKeys = String(options.extraKeywords || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const keyList = Array.from(new Set([npcName, ...extraKeys])).join(', ');

        lorebook.push(
          createLoreEntry({
            comment: `[NPC 에셋 출력식] ${npcName}`,
            content: guideLines.join('\n'),
            key: options.alwaysActive ? '' : keyList,
            insertorder: (Number(options.insertOrder) || 100) - 1,
            alwaysActive: options.alwaysActive !== false,
          })
        );

        // 화면 렌더링용 Edit Display 정규식 자동 생성
        const safeWhitelist =
          options.hideInvalidAssets !== false ? buildAssetWhitelistGroup(exposedAssetNames) : '';

        if (safeWhitelist) {
          regex.push({
            comment: `[NPC 에셋 렌더링] ${npcName}`,
            in: `\\[IMG:${escapeRegex(tagName)}:\\s*(${safeWhitelist})${EXT_OPT_RE_STR}\\s*\\]`,
            out: `<div class="p2m-npc-box"><img class="p2m-npc-img" src="{{raw::${assetPrefix}$1}}" alt="${escapeHtml(npcName)} - $1" /></div>`,
            type: 'editdisplay',
            flag: 'gi',
            ableFlag: true,
          });
          regex.push({
            comment: `[빈 에셋 숨김] ${npcName}`,
            in: `\\[IMG:${escapeRegex(tagName)}:[^\\]\\r\\n]+\\]`,
            out: '',
            type: 'editdisplay',
            flag: 'gi',
            ableFlag: true,
          });
          hardenedRegexCount = 1;
        } else {
          regex.push({
            comment: `[NPC 에셋 렌더링] ${npcName}`,
            in: `\\[IMG:${escapeRegex(tagName)}:\\s*([^\\]\\r\\n]+?)${EXT_OPT_RE_STR}\\s*\\]`,
            out: `<div class="p2m-npc-box"><img class="p2m-npc-img" src="{{raw::${assetPrefix}$1}}" alt="${escapeHtml(npcName)} - $1" /></div>`,
            type: 'editdisplay',
            flag: 'gi',
            ableFlag: true,
          });
        }

        // CSS는 RisuAI 권장대로 backgroundEmbedding에 배치
        backgroundEmbedding = [
          '<style>',
          '.p2m-npc-box {',
          '  display: flex;',
          '  justify-content: center;',
          '  margin: 10px 0;',
          '}',
          '.p2m-npc-img {',
          '  max-width: 100%;',
          `  max-height: ${maxHeight}px;`,
          '  border-radius: 10px;',
          '  object-fit: contain;',
          '  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.28);',
          '}',
          '</style>',
        ].join('\n');
      }
    }

    const linkedInfoText = assetModule ? `연동 에셋 모듈: ${assetModule.name}` : '에셋 모듈 미연동';
    const modeLabel = effectiveMode === 'preserve' ? '원본 출력식 계승' : 'NPC 전용 출력식';
    const description = [
      `유저 페르소나 '${npcName}'에서 자동 변환된 NPC 모듈 (${modeLabel} / ${linkedInfoText})`,
      `${MODULE_MARKER_PREFIX}${personaKey}]`,
    ].join('\n');

    const moduleObj = {
      name: moduleName,
      description,
      lorebook,
      regex,
      cjs,
      trigger,
      id: moduleId,
      lowLevelAccess,
      hideIcon: false,
      backgroundEmbedding,
      assets,
    };

    return {
      module: moduleObj,
      summary: {
        moduleId,
        moduleName,
        effectiveMode,
        assetCount: assets.length,
        loreCount: lorebook.length,
        regexCount: regex.length,
        strippedBlockerCount,
        hardenedRegexCount,
      },
    };
  }

  /**
   * DB 객체에 생성된 모듈을 upsert하고 선택된 채팅방/전역 설정에 적용
   * targetChatKeys: Set<string> (형식: `${charIndex}:${chatIndex}`)
   */
  function applyModuleToDatabase(
    db,
    newModule,
    { targetChatKeys, enableGlobally, disableSourceModuleId = '' }
  ) {
    if (!Array.isArray(db.modules)) db.modules = [];
    if (!Array.isArray(db.enabledModules)) db.enabledModules = [];
    if (!Array.isArray(db.characters)) db.characters = [];

    const existingIdx = db.modules.findIndex((m) => m && m.id === newModule.id);
    const isUpdate = existingIdx !== -1;
    if (isUpdate) {
      db.modules[existingIdx] = newModule;
    } else {
      db.modules.push(newModule);
    }

    // 전역 활성화 토글
    const globalIdx = db.enabledModules.indexOf(newModule.id);
    if (enableGlobally) {
      if (globalIdx === -1) db.enabledModules.push(newModule.id);
    } else if (globalIdx !== -1) {
      db.enabledModules.splice(globalIdx, 1);
    }

    // 채팅방별 적용/해제 동기화
    let addedCount = 0;
    let removedCount = 0;
    let activeChatsCount = 0;
    let disabledSourceCount = 0;

    for (let ci = 0; ci < db.characters.length; ci++) {
      const char = db.characters[ci];
      if (!char || !Array.isArray(char.chats)) continue;

      for (let chi = 0; chi < char.chats.length; chi++) {
        const chat = char.chats[chi];
        if (!chat) continue;
        if (!Array.isArray(chat.modules)) chat.modules = [];

        const chatKey = `${ci}:${chi}`;
        const shouldEnable = targetChatKeys.has(chatKey);
        const modIdx = chat.modules.indexOf(newModule.id);

        if (shouldEnable) {
          if (modIdx === -1) {
            chat.modules.push(newModule.id);
            addedCount++;
          }
          // 중복 충돌 방지: 적용 채팅방에서 원본 에셋 모듈 자동 해제
          if (disableSourceModuleId && disableSourceModuleId !== newModule.id) {
            const srcIdx = chat.modules.indexOf(disableSourceModuleId);
            if (srcIdx !== -1) {
              chat.modules.splice(srcIdx, 1);
              disabledSourceCount++;
            }
          }
          activeChatsCount++;
        } else if (modIdx !== -1) {
          chat.modules.splice(modIdx, 1);
          removedCount++;
        }
      }
    }

    return {
      isUpdate,
      addedCount,
      removedCount,
      activeChatsCount,
      disabledSourceCount,
    };
  }

  function removeModuleFromDatabase(db, moduleId) {
    if (Array.isArray(db.modules)) {
      db.modules = db.modules.filter((m) => m && m.id !== moduleId);
    }
    if (Array.isArray(db.enabledModules)) {
      db.enabledModules = db.enabledModules.filter((id) => id !== moduleId);
    }
    if (Array.isArray(db.characters)) {
      for (const char of db.characters) {
        if (!char || !Array.isArray(char.chats)) continue;
        for (const chat of char.chats) {
          if (!chat || !Array.isArray(chat.modules)) continue;
          chat.modules = chat.modules.filter((id) => id !== moduleId);
        }
      }
    }
  }

  // 테스트/외부 검증용 export (Node/CommonJS 환경에서만 작동, RisuAI 브라우저에는 영향 없음)
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      replaceUserPlaceholders,
      countUserPlaceholders,
      stripUserAssetBlockers,
      scanAssetModuleUserBlockers,
      classifyAssetNames,
      applyStrictSceneRuleToLore,
      buildAssetWhitelistGroup,
      hardenPreserveAssetRegex,
      findBestAssetModule,
      inspectAssetModule,
      buildNpcModule,
      applyModuleToDatabase,
      removeModuleFromDatabase,
      getPersonaKey,
      makeSafeTagName,
    };
  }

  // =========================================================================
  // 2. RisuAI API v3 런타임 연결 및 풀스크린 UI
  // =========================================================================

  const api =
    typeof Risuai !== 'undefined'
      ? Risuai
      : typeof risuai !== 'undefined'
      ? risuai
      : null;

  if (!api) {
    return;
  }

  const state = {
    db: null,
    currentChar: null,
    selectedPersonaIndex: 0,
    selectedAssetModuleId: '',
    autoMatchReason: 'none',
    moduleName: '',
    assetOutputMode: 'auto', // 'auto' | 'preserve' | 'npc_safe'
    alwaysActive: true,
    extraKeywords: '',
    insertOrder: 100,
    replaceUser: true,
    stripUserBlockers: true,
    hideInvalidAssets: true,
    strictSceneMatch: true,
    disableSourceModuleInChats: true,
    replaceUserInRegex: false,
    addNpcGuard: true,
    includeNote: false,
    includePersonaIcon: false,
    imageMaxHeight: 420,
    enableGlobally: false,
    chatSearch: '',
    targetChatKeys: new Set(),
    savedLinks: {},
    generatedMap: {},
    statusMessage: '',
    statusType: 'info', // 'info' | 'success' | 'error'
    confirmDeleteModId: '',
    isBusy: false,
  };

  async function safeRequestPermission(perm) {
    if (typeof api.requestPluginPermission === 'function') {
      try {
        await api.requestPluginPermission(perm);
      } catch (_) {
        // 일부 버전에서는 getDatabase 내부에서 자동 요청하므로 무시
      }
    }
  }

  async function storageGetJson(key, fallback) {
    try {
      if (!api.pluginStorage || typeof api.pluginStorage.getItem !== 'function') {
        return fallback;
      }
      const raw = await api.pluginStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch (_) {
      return fallback;
    }
  }

  async function storageSetJson(key, value) {
    try {
      if (!api.pluginStorage || typeof api.pluginStorage.setItem !== 'function') {
        return;
      }
      await api.pluginStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      console.warn(`[${PLUGIN_ID}] storage save failed:`, err);
    }
  }

  async function loadAllData() {
    state.isBusy = true;
    render();
    try {
      await safeRequestPermission('db');
      const db = await api.getDatabase([
        'personas',
        'modules',
        'enabledModules',
        'characters',
        'selectedPersona',
      ]);
      if (!db) {
        setStatus('RisuAI DB 접근 권한이 거부되었거나 불러오지 못했습니다.', 'error');
        state.isBusy = false;
        render();
        return;
      }

      state.db = db;
      state.savedLinks = await storageGetJson(STORAGE_KEY_LINKS, {});
      state.generatedMap = await storageGetJson(STORAGE_KEY_GENERATED, {});

      if (typeof api.getCharacter === 'function') {
        try {
          state.currentChar = await api.getCharacter();
        } catch (_) {
          state.currentChar = null;
        }
      }

      const personas = Array.isArray(db.personas) ? db.personas : [];
      if (
        typeof db.selectedPersona === 'number' &&
        db.selectedPersona >= 0 &&
        db.selectedPersona < personas.length
      ) {
        state.selectedPersonaIndex = db.selectedPersona;
      } else {
        state.selectedPersonaIndex = 0;
      }

      onPersonaSelected(state.selectedPersonaIndex, { preserveStatus: true });
      setStatus(
        `불러오기 완료 — 페르소나 ${personas.length}개, 모듈 ${(db.modules || []).length}개, 캐릭터 ${(db.characters || []).length}명`,
        'info'
      );
    } catch (err) {
      setStatus(`데이터 불러오기 실패: ${err && err.message ? err.message : String(err)}`, 'error');
    } finally {
      state.isBusy = false;
      render();
    }
  }

  function setStatus(message, type = 'info') {
    state.statusMessage = message;
    state.statusType = type;
  }

  function getSelectedPersona() {
    const personas = state.db && Array.isArray(state.db.personas) ? state.db.personas : [];
    return personas[state.selectedPersonaIndex] || null;
  }

  function getSelectedPersonaKey() {
    const p = getSelectedPersona();
    return p ? getPersonaKey(p, state.selectedPersonaIndex) : '';
  }

  function findExistingGeneratedModule(personaKey, modulesOverride) {
    const modules = Array.isArray(modulesOverride)
      ? modulesOverride
      : state.db && Array.isArray(state.db.modules)
      ? state.db.modules
      : [];
    const meta = state.generatedMap[personaKey];
    if (meta && meta.moduleId) {
      const byId = modules.find((m) => m && m.id === meta.moduleId);
      if (byId) return byId;
    }
    const marker = `${MODULE_MARKER_PREFIX}${personaKey}]`;
    return modules.find((m) => m && typeof m.description === 'string' && m.description.includes(marker)) || null;
  }

  function onPersonaSelected(index, { preserveStatus = false } = {}) {
    const personas = state.db && Array.isArray(state.db.personas) ? state.db.personas : [];
    if (!personas[index]) return;

    state.selectedPersonaIndex = index;
    const persona = personas[index];
    const personaKey = getPersonaKey(persona, index);
    const modules = Array.isArray(state.db.modules) ? state.db.modules : [];

    // 1) 연동 에셋 모듈 자동 탐색
    const match = findBestAssetModule(persona, personaKey, modules, state.savedLinks);
    state.selectedAssetModuleId = match.moduleId;
    state.autoMatchReason = match.reason;

    // 2) 기존에 이 페르소나로 만든 NPC 모듈이 있으면 설정과 적용 채팅방 상태 불러오기
    const existingMod = findExistingGeneratedModule(personaKey);
    const savedMeta = state.generatedMap[personaKey];

    state.moduleName = existingMod ? existingMod.name : `[NPC] ${persona.name || '이름 없음'}`;
    if (savedMeta && savedMeta.options) {
      state.assetOutputMode = savedMeta.options.assetOutputMode || 'auto';
      state.alwaysActive = savedMeta.options.alwaysActive !== false;
      state.extraKeywords = savedMeta.options.extraKeywords || '';
      state.insertOrder = savedMeta.options.insertOrder ?? 100;
      state.replaceUser = savedMeta.options.replaceUser !== false;
      state.stripUserBlockers = savedMeta.options.stripUserBlockers !== false;
      state.hideInvalidAssets = savedMeta.options.hideInvalidAssets !== false;
      state.strictSceneMatch = savedMeta.options.strictSceneMatch !== false;
      state.disableSourceModuleInChats = savedMeta.options.disableSourceModuleInChats !== false;
      state.replaceUserInRegex = Boolean(savedMeta.options.replaceUserInRegex);
      state.addNpcGuard = savedMeta.options.addNpcGuard !== false;
      state.includeNote = Boolean(savedMeta.options.includeNote);
      state.includePersonaIcon = Boolean(savedMeta.options.includePersonaIcon);
      state.imageMaxHeight = savedMeta.options.imageMaxHeight || 420;
    } else {
      state.assetOutputMode = 'auto';
      state.alwaysActive = true;
      state.extraKeywords = '';
      state.insertOrder = 100;
      state.replaceUser = true;
      state.stripUserBlockers = true;
      state.hideInvalidAssets = true;
      state.strictSceneMatch = true;
      state.disableSourceModuleInChats = true;
      state.replaceUserInRegex = false;
      state.addNpcGuard = true;
      state.includeNote = false;
      state.includePersonaIcon = false;
      state.imageMaxHeight = 420;
    }

    // 기존 적용된 채팅방/전역 상태 반영
    state.targetChatKeys = new Set();
    state.enableGlobally = false;
    if (existingMod) {
      const enabledModules = Array.isArray(state.db.enabledModules) ? state.db.enabledModules : [];
      state.enableGlobally = enabledModules.includes(existingMod.id);
      const chars = Array.isArray(state.db.characters) ? state.db.characters : [];
      for (let ci = 0; ci < chars.length; ci++) {
        const ch = chars[ci];
        if (!ch || !Array.isArray(ch.chats)) continue;
        for (let chi = 0; chi < ch.chats.length; chi++) {
          const chat = ch.chats[chi];
          if (chat && Array.isArray(chat.modules) && chat.modules.includes(existingMod.id)) {
            state.targetChatKeys.add(`${ci}:${chi}`);
          }
        }
      }
    }

    if (!preserveStatus) {
      setStatus(`페르소나 '${persona.name || '이름 없음'}' 선택됨`, 'info');
    }
  }

  function getCurrentChatKey() {
    if (!state.db || !Array.isArray(state.db.characters) || !state.currentChar) return null;
    const targetId = state.currentChar.chaId;
    const targetName = state.currentChar.name;
    const ci = state.db.characters.findIndex(
      (c) => c && ((targetId && c.chaId === targetId) || (!targetId && c.name === targetName))
    );
    if (ci === -1) return null;
    const ch = state.db.characters[ci];
    const chi = typeof ch.chatPage === 'number' && ch.chats && ch.chats[ch.chatPage] ? ch.chatPage : 0;
    if (!ch.chats || !ch.chats[chi]) return null;
    return `${ci}:${chi}`;
  }

  async function commitDatabase(freshDb) {
    await safeRequestPermission('dbWrite');
    const payload = {
      modules: freshDb.modules,
      enabledModules: freshDb.enabledModules,
      characters: freshDb.characters,
    };
    if (typeof api.setDatabaseLite === 'function') {
      await api.setDatabaseLite(payload);
    } else if (typeof api.setDatabase === 'function') {
      await api.setDatabase(payload);
    } else {
      throw new Error('setDatabaseLite / setDatabase API를 찾을 수 없습니다.');
    }
  }

  async function handleConvertAndApply() {
    const persona = getSelectedPersona();
    if (!persona) {
      setStatus('변환할 유저 페르소나를 먼저 선택해 주세요.', 'error');
      render();
      return;
    }

    state.isBusy = true;
    render();

    try {
      // 저장 직전에 최신 DB 상태를 다시 읽어와 충돌 방지
      await safeRequestPermission('db');
      const freshDb = await api.getDatabase([
        'personas',
        'modules',
        'enabledModules',
        'characters',
        'selectedPersona',
      ]);
      if (!freshDb) {
        throw new Error('DB를 불러오지 못했습니다. 권한을 확인해 주세요.');
      }

      const freshPersonas = Array.isArray(freshDb.personas) ? freshDb.personas : [];
      const freshPersona = freshPersonas[state.selectedPersonaIndex] || persona;
      const personaKey = getPersonaKey(freshPersona, state.selectedPersonaIndex);
      const freshModules = Array.isArray(freshDb.modules) ? freshDb.modules : [];
      const assetModule = state.selectedAssetModuleId
        ? freshModules.find((m) => m && m.id === state.selectedAssetModuleId) || null
        : null;

      const existingMod = findExistingGeneratedModule(personaKey, freshModules);

      const options = {
        moduleName: state.moduleName,
        assetOutputMode: state.assetOutputMode,
        alwaysActive: state.alwaysActive,
        extraKeywords: state.extraKeywords,
        insertOrder: state.insertOrder,
        replaceUser: state.replaceUser,
        stripUserBlockers: state.stripUserBlockers,
        hideInvalidAssets: state.hideInvalidAssets,
        strictSceneMatch: state.strictSceneMatch,
        disableSourceModuleInChats: state.disableSourceModuleInChats,
        replaceUserInRegex: state.replaceUserInRegex,
        addNpcGuard: state.addNpcGuard,
        includeNote: state.includeNote,
        includePersonaIcon: state.includePersonaIcon,
        imageMaxHeight: state.imageMaxHeight,
      };

      const { module: builtModule, summary } = buildNpcModule({
        persona: freshPersona,
        personaKey,
        assetModule,
        existingModuleId: existingMod ? existingMod.id : '',
        options,
      });

      const applyRes = applyModuleToDatabase(freshDb, builtModule, {
        targetChatKeys: state.targetChatKeys,
        enableGlobally: state.enableGlobally,
        disableSourceModuleId:
          state.disableSourceModuleInChats && state.selectedAssetModuleId
            ? state.selectedAssetModuleId
            : '',
      });

      await commitDatabase(freshDb);
      state.db = freshDb;

      // 페르소나 ↔ 에셋 모듈 연동 기록 및 생성 메타데이터 영구 저장
      if (state.selectedAssetModuleId) {
        state.savedLinks[personaKey] = state.selectedAssetModuleId;
      } else {
        delete state.savedLinks[personaKey];
      }
      await storageSetJson(STORAGE_KEY_LINKS, state.savedLinks);

      state.generatedMap[personaKey] = {
        moduleId: builtModule.id,
        personaName: freshPersona.name || '이름 없음',
        assetModuleId: state.selectedAssetModuleId || '',
        assetModuleName: assetModule ? assetModule.name : '',
        updatedAt: new Date().toISOString(),
        options,
      };
      await storageSetJson(STORAGE_KEY_GENERATED, state.generatedMap);

      const modeText = summary.effectiveMode === 'preserve' ? '원본 출력식 계승' : 'NPC 전용 출력식';
      const actionText = applyRes.isUpdate ? '업데이트' : '신규 생성';
      const extraBadges = [];
      if (summary.strippedBlockerCount > 0) extraBadges.push(`금지 문구 ${summary.strippedBlockerCount}건 제거`);
      if (summary.hardenedRegexCount > 0) extraBadges.push('빈 에셋 자동 숨김 적용');
      if (applyRes.disabledSourceCount > 0) extraBadges.push(`원본 모듈 ${applyRes.disabledSourceCount}개 채팅 해제`);
      const extraText = extraBadges.length > 0 ? `, ${extraBadges.join(', ')}` : '';
      setStatus(
        `완료! '${summary.moduleName}' ${actionText} (${modeText}, 에셋 ${summary.assetCount}개, 로어북 ${summary.loreCount}개, 정규식 ${summary.regexCount}개${extraText}) — 적용 채팅방 ${applyRes.activeChatsCount}개${state.enableGlobally ? ' + 전역 활성화' : ''}`,
        'success'
      );
    } catch (err) {
      setStatus(`변환/적용 중 오류: ${err && err.message ? err.message : String(err)}`, 'error');
    } finally {
      state.isBusy = false;
      render();
    }
  }

  async function handleQuickResync(personaKey) {
    if (!state.db || !Array.isArray(state.db.personas)) return;
    const pIdx = state.db.personas.findIndex((p, i) => getPersonaKey(p, i) === personaKey);
    if (pIdx === -1) {
      setStatus('원본 페르소나를 DB에서 찾을 수 없습니다.', 'error');
      render();
      return;
    }
    onPersonaSelected(pIdx, { preserveStatus: true });
    await handleConvertAndApply();
  }

  async function handleDeleteGeneratedModule(personaKey, moduleId) {
    state.isBusy = true;
    render();
    try {
      await safeRequestPermission('db');
      const freshDb = await api.getDatabase([
        'personas',
        'modules',
        'enabledModules',
        'characters',
        'selectedPersona',
      ]);
      if (!freshDb) throw new Error('DB를 불러오지 못했습니다.');

      removeModuleFromDatabase(freshDb, moduleId);
      await commitDatabase(freshDb);

      state.db = freshDb;
      delete state.generatedMap[personaKey];
      await storageSetJson(STORAGE_KEY_GENERATED, state.generatedMap);

      onPersonaSelected(state.selectedPersonaIndex, { preserveStatus: true });
      setStatus('생성된 NPC 모듈과 채팅방 적용 상태를 모두 정리했습니다.', 'success');
    } catch (err) {
      setStatus(`삭제 실패: ${err && err.message ? err.message : String(err)}`, 'error');
    } finally {
      state.isBusy = false;
      render();
    }
  }

  // =========================================================================
  // 3. UI 렌더링
  // =========================================================================

  function injectStyles() {
    if (document.getElementById('p2m-root-style')) return;
    const style = document.createElement('style');
    style.id = 'p2m-root-style';
    style.textContent = `
      * { box-sizing: border-box; }
      html, body {
        margin: 0;
        padding: 0;
        width: 100%;
        height: 100%;
        background: #14161c;
        color: #e6e9f2;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Malgun Gothic", sans-serif;
        font-size: 14px;
        line-height: 1.45;
      }
      .p2m-shell {
        display: flex;
        flex-direction: column;
        height: 100vh;
        max-width: 1200px;
        margin: 0 auto;
        padding: 16px;
        gap: 12px;
      }
      .p2m-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 12px 16px;
        background: #1d2029;
        border: 1px solid #2d3242;
        border-radius: 12px;
      }
      .p2m-title-wrap h1 {
        margin: 0;
        font-size: 17px;
        font-weight: 700;
        color: #ffffff;
      }
      .p2m-title-wrap p {
        margin: 2px 0 0;
        font-size: 12px;
        color: #9ba3b8;
      }
      .p2m-header-actions {
        display: flex;
        gap: 8px;
      }
      .p2m-status {
        padding: 10px 14px;
        border-radius: 10px;
        font-size: 13px;
        border: 1px solid #2d3242;
        background: #1b2230;
        color: #cbd5e1;
      }
      .p2m-status.success {
        background: #142b21;
        border-color: #226649;
        color: #86efac;
      }
      .p2m-status.error {
        background: #2f171b;
        border-color: #7f2933;
        color: #fca5a5;
      }
      .p2m-main {
        display: grid;
        grid-template-columns: 1.15fr 0.85fr;
        gap: 14px;
        flex: 1;
        min-height: 0;
        overflow-y: auto;
      }
      @media (max-width: 860px) {
        .p2m-main {
          grid-template-columns: 1fr;
        }
      }
      .p2m-col {
        display: flex;
        flex-direction: column;
        gap: 12px;
        min-height: 0;
      }
      .p2m-card {
        background: #1d2029;
        border: 1px solid #2d3242;
        border-radius: 12px;
        padding: 14px 16px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .p2m-card-title {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 14px;
        font-weight: 700;
        color: #f8fafc;
      }
      .p2m-badge {
        display: inline-block;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 600;
        background: #273046;
        color: #93c5fd;
      }
      .p2m-badge.green {
        background: #153528;
        color: #6ee7b7;
      }
      .p2m-badge.amber {
        background: #3a2b14;
        color: #fcd34d;
      }
      label.p2m-label {
        display: flex;
        flex-direction: column;
        gap: 5px;
        font-size: 12px;
        color: #b5bdd0;
      }
      select, input[type="text"], input[type="number"] {
        width: 100%;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid #353c50;
        background: #13161d;
        color: #f1f5f9;
        font-size: 13px;
        outline: none;
      }
      select:focus, input:focus {
        border-color: #60a5fa;
      }
      .p2m-preview {
        background: #13161d;
        border: 1px solid #2a3040;
        border-radius: 8px;
        padding: 10px;
        font-size: 12px;
        color: #cbd5e1;
        max-height: 110px;
        overflow-y: auto;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .p2m-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        max-height: 74px;
        overflow-y: auto;
      }
      .p2m-chip {
        padding: 2px 7px;
        border-radius: 6px;
        background: #262b38;
        color: #cbd5e1;
        font-size: 11px;
      }
      .p2m-row {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
      }
      .p2m-check {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 13px;
        color: #dce2f0;
        cursor: pointer;
        user-select: none;
      }
      .p2m-check input[type="checkbox"] {
        width: 15px;
        height: 15px;
        accent-color: #3b82f6;
        cursor: pointer;
      }
      .p2m-hint {
        font-size: 11.5px;
        color: #8f98ae;
        margin: 0;
      }
      .p2m-btn {
        padding: 8px 14px;
        border-radius: 8px;
        border: 1px solid #384056;
        background: #262c3b;
        color: #eef2ff;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.15s ease;
      }
      .p2m-btn:hover:not(:disabled) {
        background: #333b50;
      }
      .p2m-btn:disabled {
        opacity: 0.55;
        cursor: not-allowed;
      }
      .p2m-btn.primary {
        background: #2563eb;
        border-color: #3b82f6;
        color: #ffffff;
        padding: 11px 16px;
        font-size: 14px;
      }
      .p2m-btn.primary:hover:not(:disabled) {
        background: #1d4ed8;
      }
      .p2m-btn.danger {
        background: #3b1c22;
        border-color: #7f2933;
        color: #fecaca;
      }
      .p2m-btn.sm {
        padding: 5px 9px;
        font-size: 12px;
      }
      .p2m-chat-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
        max-height: 330px;
        overflow-y: auto;
        padding-right: 4px;
      }
      .p2m-char-group {
        border: 1px solid #2a3040;
        border-radius: 8px;
        padding: 8px 10px;
        background: #151821;
      }
      .p2m-char-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-weight: 700;
        font-size: 13px;
        color: #e2e8f0;
        margin-bottom: 6px;
      }
      .p2m-chat-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 4px 4px;
        border-radius: 6px;
      }
      .p2m-chat-item:hover {
        background: #1f2433;
      }
      .p2m-managed-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
        max-height: 190px;
        overflow-y: auto;
      }
      .p2m-managed-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 8px 10px;
        background: #151821;
        border: 1px solid #2a3040;
        border-radius: 8px;
      }
      .p2m-managed-meta {
        font-size: 12px;
        color: #9ba3b8;
      }
      .p2m-toolbar {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
      }
      .p2m-blocker-box {
        background: #241e14;
        border: 1px solid #6b4e1b;
        border-radius: 8px;
        padding: 8px 10px;
        font-size: 12px;
        color: #fde68a;
        max-height: 110px;
        overflow-y: auto;
      }
      .p2m-blocker-item {
        margin-top: 4px;
        color: #fca5a5;
        text-decoration: line-through;
        word-break: break-word;
      }
    `;
    document.head.appendChild(style);
  }

  function render() {
    injectStyles();

    const personas = state.db && Array.isArray(state.db.personas) ? state.db.personas : [];
    const modules = state.db && Array.isArray(state.db.modules) ? state.db.modules : [];
    const characters = state.db && Array.isArray(state.db.characters) ? state.db.characters : [];

    const selectedPersona = getSelectedPersona();
    const selectedPersonaKey = getSelectedPersonaKey();
    const existingMod = selectedPersonaKey ? findExistingGeneratedModule(selectedPersonaKey) : null;
    const selectableAssetModules = modules.filter((m) => m && !isGeneratedNpcModule(m));
    const selectedAssetMod = state.selectedAssetModuleId
      ? modules.find((m) => m && m.id === state.selectedAssetModuleId) || null
      : null;
    const assetInfo = inspectAssetModule(selectedAssetMod);
    const blockerScan = scanAssetModuleUserBlockers(selectedAssetMod);
    const userPlaceholderCount = selectedPersona
      ? countUserPlaceholders(selectedPersona.personaPrompt || '')
      : 0;

    const currentChatKey = getCurrentChatKey();
    const matchBadge =
      state.autoMatchReason === 'saved'
        ? '<span class="p2m-badge green">이전 연동 자동 불러옴</span>'
        : state.autoMatchReason === 'name_match'
        ? '<span class="p2m-badge green">이름 기준 자동 매칭</span>'
        : '<span class="p2m-badge">직접 선택</span>';

    const effectivePreviewMode =
      state.assetOutputMode === 'auto' ? assetInfo.recommendedMode : state.assetOutputMode;
    const effectiveModeLabel =
      effectivePreviewMode === 'preserve'
        ? '원본 에셋 모듈의 출력식·정규식·CSS를 그대로 계승 (+ {{user}} 치환)'
        : '메인 봇과 충돌 없는 NPC 전용 태그([IMG:이름:에셋명]) + 출력 지시문 + 정규식 자동 생성';

    const searchNorm = state.chatSearch.trim().toLowerCase();

    // 캐릭터/채팅방 리스트 HTML (현재 캐릭터 우선 정렬)
    const indexedChars = characters
      .map((char, ci) => ({ char, ci }))
      .filter(({ char }) => char && Array.isArray(char.chats) && char.chats.length > 0);

    indexedChars.sort((a, b) => {
      const aIsCurrent = currentChatKey && currentChatKey.startsWith(`${a.ci}:`) ? 1 : 0;
      const bIsCurrent = currentChatKey && currentChatKey.startsWith(`${b.ci}:`) ? 1 : 0;
      return bIsCurrent - aIsCurrent;
    });

    const chatGroupsHtml = indexedChars
      .map(({ char, ci }) => {
        const charName = char.name || `캐릭터 #${ci + 1}`;
        const matchingChats = char.chats
          .map((chat, chi) => ({ chat, chi }))
          .filter(({ chat }) => {
            if (!chat) return false;
            if (!searchNorm) return true;
            const cName = String(chat.name || '').toLowerCase();
            return charName.toLowerCase().includes(searchNorm) || cName.includes(searchNorm);
          });

        if (matchingChats.length === 0) return '';

        const isCurrentChar = currentChatKey && currentChatKey.startsWith(`${ci}:`);
        const rows = matchingChats
          .map(({ chat, chi }) => {
            const key = `${ci}:${chi}`;
            const checked = state.targetChatKeys.has(key) ? 'checked' : '';
            const isCurrentChat = currentChatKey === key;
            const chatLabel = chat.name || `채팅 #${chi + 1}`;
            const msgCount = Array.isArray(chat.message) ? chat.message.length : 0;
            return `
              <div class="p2m-chat-item">
                <label class="p2m-check" style="flex:1;">
                  <input type="checkbox" class="p2m-chat-chk" data-chat-key="${escapeHtml(key)}" ${checked} />
                  <span>${escapeHtml(chatLabel)}</span>
                  ${isCurrentChat ? '<span class="p2m-badge green">현재 채팅</span>' : ''}
                </label>
                <span class="p2m-hint">${msgCount}개 메시지</span>
              </div>
            `;
          })
          .join('');

        return `
          <div class="p2m-char-group">
            <div class="p2m-char-header">
              <span>${escapeHtml(charName)} ${isCurrentChar ? '<span class="p2m-badge">현재 캐릭터</span>' : ''}</span>
              <button type="button" class="p2m-btn sm p2m-select-char-all" data-char-index="${ci}">전체 토글</button>
            </div>
            ${rows}
          </div>
        `;
      })
      .filter(Boolean)
      .join('');

    // 변환된 NPC 모듈 목록
    const generatedEntries = Object.entries(state.generatedMap)
      .map(([pKey, meta]) => {
        const mod = modules.find((m) => m && m.id === meta.moduleId);
        return { pKey, meta, mod };
      })
      .filter((item) => item.mod);

    const managedHtml =
      generatedEntries.length === 0
        ? '<p class="p2m-hint">아직 변환된 NPC 모듈이 없습니다. 위에서 페르소나를 변환해 보세요.</p>'
        : generatedEntries
            .map(({ pKey, meta, mod }) => {
              const aCount = Array.isArray(mod.assets) ? mod.assets.length : 0;
              return `
                <div class="p2m-managed-item">
                  <div>
                    <div style="font-weight:700; color:#f8fafc;">${escapeHtml(mod.name)}</div>
                    <div class="p2m-managed-meta">
                      페르소나: ${escapeHtml(meta.personaName || '-')} · 에셋 ${aCount}개
                      ${meta.assetModuleName ? `· 연동: ${escapeHtml(meta.assetModuleName)}` : ''}
                    </div>
                  </div>
                  <div class="p2m-toolbar">
                    <button type="button" class="p2m-btn sm p2m-resync-btn" data-pkey="${escapeHtml(pKey)}" ${state.isBusy ? 'disabled' : ''}>재동기화</button>
                    <button type="button" class="p2m-btn sm danger p2m-del-btn" data-pkey="${escapeHtml(pKey)}" data-mod-id="${escapeHtml(mod.id)}" ${state.isBusy ? 'disabled' : ''}>${
                      state.confirmDeleteModId === mod.id ? '정말 삭제?' : '삭제'
                    }</button>
                  </div>
                </div>
              `;
            })
            .join('');

    document.body.innerHTML = `
      <div class="p2m-shell">
        <div class="p2m-header">
          <div class="p2m-title-wrap">
            <h1>페르소나 → NPC 모듈 변환기</h1>
            <p>유저 페르소나 설정과 에셋 모듈을 합쳐 NPC 모듈로 자동 변환하고 다른 채팅방에 즉시 적용합니다.</p>
          </div>
          <div class="p2m-header-actions">
            <button type="button" id="p2m-refresh-btn" class="p2m-btn" ${state.isBusy ? 'disabled' : ''}>새로고침</button>
            <button type="button" id="p2m-close-btn" class="p2m-btn">닫기</button>
          </div>
        </div>

        ${
          state.statusMessage
            ? `<div class="p2m-status ${escapeHtml(state.statusType)}">${escapeHtml(state.statusMessage)}</div>`
            : ''
        }

        <div class="p2m-main">
          <div class="p2m-col">
            <!-- 1단계: 유저 페르소나 -->
            <div class="p2m-card">
              <div class="p2m-card-title">
                <span>1. 변환할 유저 페르소나 선택</span>
                ${
                  existingMod
                    ? '<span class="p2m-badge amber">기존 NPC 모듈 업데이트 모드</span>'
                    : '<span class="p2m-badge">신규 NPC 모듈 생성</span>'
                }
              </div>
              <label class="p2m-label">
                유저 페르소나 (${personas.length}개)
                <select id="p2m-persona-select">
                  ${
                    personas.length === 0
                      ? '<option value="">등록된 유저 페르소나가 없습니다</option>'
                      : personas
                          .map(
                            (p, idx) =>
                              `<option value="${idx}" ${idx === state.selectedPersonaIndex ? 'selected' : ''}>${escapeHtml(
                                p && p.name ? p.name : `페르소나 #${idx + 1}`
                              )}</option>`
                          )
                          .join('')
                  }
                </select>
              </label>
              ${
                selectedPersona
                  ? `
                    <div class="p2m-preview">${escapeHtml(
                      (selectedPersona.personaPrompt || '(페르소나 설명이 비어 있습니다)').trim()
                    )}</div>
                    <p class="p2m-hint">
                      감지된 <code>{{user}}</code> 표기: <b>${userPlaceholderCount}개</b>
                      ${selectedPersona.icon ? ' · 프로필 아이콘 보유' : ' · 프로필 아이콘 없음'}
                      ${selectedPersona.note ? ' · 메모 보유' : ''}
                    </p>
                  `
                  : ''
              }
            </div>

            <!-- 2단계: 페르소나 에셋 모듈 연동 -->
            <div class="p2m-card">
              <div class="p2m-card-title">
                <span>2. 페르소나 에셋 모듈 연동</span>
                ${matchBadge}
              </div>
              <label class="p2m-label">
                연동할 에셋 모듈 선택 (한 번 연동하면 다음에도 자동으로 불러옵니다)
                <select id="p2m-asset-module-select">
                  <option value="">(연동 안 함 — 페르소나 프로필 아이콘만 사용)</option>
                  ${selectableAssetModules
                    .map((m) => {
                      const aLen = Array.isArray(m.assets) ? m.assets.length : 0;
                      const rLen = Array.isArray(m.regex) ? m.regex.length : 0;
                      const selected = m.id === state.selectedAssetModuleId ? 'selected' : '';
                      return `<option value="${escapeHtml(m.id)}" ${selected}>${escapeHtml(
                        m.name || '(이름 없음)'
                      )} [에셋 ${aLen} / 정규식 ${rLen}]</option>`;
                    })
                    .join('')}
                </select>
              </label>
              ${
                selectedAssetMod
                  ? `
                    <p class="p2m-hint">
                      에셋 <b>${assetInfo.assetCount}개</b> · 로어북 <b>${assetInfo.loreCount}개</b> · 정규식 <b>${assetInfo.regexCount}개</b> · CSS ${
                      assetInfo.hasCss ? '<b>있음</b>' : '없음'
                    }
                    </p>
                    ${
                      assetInfo.assetNames.length > 0
                        ? `<div class="p2m-chips">${assetInfo.assetNames
                            .slice(0, 40)
                            .map((n) => `<span class="p2m-chip">${escapeHtml(n)}</span>`)
                            .join('')}${
                            assetInfo.assetNames.length > 40
                              ? `<span class="p2m-chip">+${assetInfo.assetNames.length - 40}개 더</span>`
                              : ''
                          }</div>`
                        : '<p class="p2m-hint">이 모듈에는 등록된 추가 에셋이 없습니다.</p>'
                    }
                    ${
                      blockerScan.totalCount > 0
                        ? `
                          <div class="p2m-blocker-box">
                            <div><b>충돌/금지 문구 ${blockerScan.totalCount}건 감지</b> ${
                            state.stripUserBlockers ? '(변환 시 자동 제거됨)' : '(제거 꺼짐)'
                          }</div>
                            ${blockerScan.items
                              .map((it) =>
                                it.snippets
                                  .map(
                                    (sn) =>
                                      `<div class="p2m-blocker-item">[${escapeHtml(
                                        it.loreComment
                                      )}] ${escapeHtml(sn)}</div>`
                                  )
                                  .join('')
                              )
                              .join('')}
                          </div>
                        `
                        : '<p class="p2m-hint">연동 모듈 로어북의 출력 금지/타 캐릭터 차단 문구: 감지 안 됨 (0건)</p>'
                    }
                  `
                  : '<p class="p2m-hint">페르소나용 에셋 모듈을 선택하면 에셋과 출력식을 자동으로 가져옵니다.</p>'
              }
            </div>

            <!-- 3단계: 변환 및 에셋 출력 방식 설정 -->
            <div class="p2m-card">
              <div class="p2m-card-title">
                <span>3. 설정 및 에셋 출력 방식</span>
              </div>
              <div class="p2m-row">
                <label class="p2m-label">
                  생성할 NPC 모듈 이름
                  <input type="text" id="p2m-module-name" value="${escapeHtml(state.moduleName)}" placeholder="[NPC] 페르소나 이름" />
                </label>
                <label class="p2m-label">
                  에셋 출력 방식
                  <select id="p2m-output-mode">
                    <option value="auto" ${state.assetOutputMode === 'auto' ? 'selected' : ''}>자동 추천 (가장 안전)</option>
                    <option value="preserve" ${state.assetOutputMode === 'preserve' ? 'selected' : ''}>원본 에셋 모듈 출력식 계승</option>
                    <option value="npc_safe" ${state.assetOutputMode === 'npc_safe' ? 'selected' : ''}>충돌 방지 NPC 전용 출력식 생성</option>
                  </select>
                </label>
              </div>
              <p class="p2m-hint">현재 적용 방식: ${escapeHtml(effectiveModeLabel)}</p>

              <div class="p2m-row">
                <label class="p2m-label">
                  로어북 활성화 방식
                  <select id="p2m-lore-activation">
                    <option value="always" ${state.alwaysActive ? 'selected' : ''}>항상 활성화 (권장)</option>
                    <option value="keyword" ${!state.alwaysActive ? 'selected' : ''}>이름/키워드 언급 시 활성화</option>
                  </select>
                </label>
                <label class="p2m-label">
                  로어북 삽입 순서 (Insert Order)
                  <input type="number" id="p2m-insert-order" value="${escapeHtml(state.insertOrder)}" />
                </label>
              </div>

              ${
                !state.alwaysActive
                  ? `
                    <label class="p2m-label">
                      추가 활성화 키워드 (쉼표로 구분, 페르소나 이름은 자동 포함)
                      <input type="text" id="p2m-extra-keywords" value="${escapeHtml(state.extraKeywords)}" placeholder="별명1, 별명2" />
                    </label>
                  `
                  : ''
              }

              ${
                effectivePreviewMode === 'npc_safe'
                  ? `
                    <label class="p2m-label">
                      NPC 에셋 최대 높이 (px)
                      <input type="number" id="p2m-img-max-height" min="120" max="900" value="${escapeHtml(state.imageMaxHeight)}" />
                    </label>
                  `
                  : ''
              }

              <label class="p2m-check">
                <input type="checkbox" id="p2m-hide-invalid-assets" ${state.hideInvalidAssets ? 'checked' : ''} />
                <span>없는 에셋 키워드 출력 시 빈 박스 자동 숨김 + 확장자 자동 보정 (권장)</span>
              </label>
              <label class="p2m-check">
                <input type="checkbox" id="p2m-strict-scene-match" ${state.strictSceneMatch ? 'checked' : ''} />
                <span>에셋 상황 일치 강화 (NSFW/일상 섞임 방지 + 억지 다양성 제거, 권장)</span>
              </label>
              <label class="p2m-check">
                <input type="checkbox" id="p2m-disable-source-mod" ${state.disableSourceModuleInChats ? 'checked' : ''} />
                <span>적용한 채팅방에서 원본 에셋 모듈 자동 끄기 (중복 충돌 방지)</span>
              </label>
              <label class="p2m-check">
                <input type="checkbox" id="p2m-replace-user" ${state.replaceUser ? 'checked' : ''} />
                <span>설정·로어북 안의 <code>{{user}}</code>를 페르소나 이름으로 자동 치환</span>
              </label>
              <label class="p2m-check">
                <input type="checkbox" id="p2m-npc-guard" ${state.addNpcGuard ? 'checked' : ''} />
                <span>AI 혼동 방지용 NPC 역할 명시 헤더 자동 추가 (플레이어와 분리)</span>
              </label>
              <label class="p2m-check">
                <input type="checkbox" id="p2m-include-note" ${state.includeNote ? 'checked' : ''} />
                <span>페르소나 메모(Note)도 설정 로어북에 함께 포함</span>
              </label>
              <label class="p2m-check">
                <input type="checkbox" id="p2m-include-icon" ${state.includePersonaIcon ? 'checked' : ''} />
                <span>페르소나 기본 프로필 아이콘도 에셋 목록에 추가</span>
              </label>
              ${
                effectivePreviewMode === 'preserve'
                  ? `
                    <label class="p2m-check">
                      <input type="checkbox" id="p2m-strip-user-blockers" ${state.stripUserBlockers ? 'checked' : ''} />
                      <span>연동 모듈 로어북의 <code>Do not ... {{user}}</code> · <code>other than ...</code> 충돌 문구 자동 제거 (권장)</span>
                    </label>
                    <label class="p2m-check">
                      <input type="checkbox" id="p2m-replace-regex-user" ${state.replaceUserInRegex ? 'checked' : ''} />
                      <span>원본 정규식 안의 <code>{{user}}</code>도 치환 (필요할 때만 켜기)</span>
                    </label>
                  `
                  : ''
              }
            </div>
          </div>

          <div class="p2m-col">
            <!-- 4단계: 적용할 채팅방 선택 -->
            <div class="p2m-card" style="flex:1;">
              <div class="p2m-card-title">
                <span>4. 자동 적용할 다른 채팅방 선택</span>
                <span class="p2m-badge green">선택됨 ${state.targetChatKeys.size}개</span>
              </div>

              <div class="p2m-toolbar">
                ${
                  currentChatKey
                    ? `<button type="button" id="p2m-pick-current-chat" class="p2m-btn sm">현재 채팅방 추가</button>`
                    : ''
                }
                <button type="button" id="p2m-clear-chats" class="p2m-btn sm">선택 초기화</button>
              </div>

              <input type="text" id="p2m-chat-search" value="${escapeHtml(state.chatSearch)}" placeholder="캐릭터 또는 채팅방 이름 검색..." />

              <div class="p2m-chat-list">
                ${chatGroupsHtml || '<p class="p2m-hint">표시할 채팅방이 없습니다.</p>'}
              </div>

              <label class="p2m-check" style="margin-top:4px;">
                <input type="checkbox" id="p2m-enable-global" ${state.enableGlobally ? 'checked' : ''} />
                <span>전역 모듈(모든 채팅방)로도 활성화</span>
              </label>

              <button type="button" id="p2m-run-btn" class="p2m-btn primary" ${
                state.isBusy || !selectedPersona ? 'disabled' : ''
              }>
                ${
                  state.isBusy
                    ? '처리 중...'
                    : existingMod
                    ? 'NPC 모듈 업데이트 및 선택한 채팅방에 자동 적용'
                    : 'NPC 모듈 생성 및 선택한 채팅방에 자동 적용'
                }
              </button>
            </div>

            <!-- 관리 섹션 -->
            <div class="p2m-card">
              <div class="p2m-card-title">
                <span>변환된 NPC 모듈 관리</span>
                <span class="p2m-badge">${generatedEntries.length}개</span>
              </div>
              <div class="p2m-managed-list">
                ${managedHtml}
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    bindEvents();
  }

  function bindEvents() {
    const closeBtn = document.getElementById('p2m-close-btn');
    if (closeBtn) {
      closeBtn.addEventListener('click', async () => {
        await api.hideContainer();
      });
    }

    const refreshBtn = document.getElementById('p2m-refresh-btn');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => loadAllData());
    }

    const personaSel = document.getElementById('p2m-persona-select');
    if (personaSel) {
      personaSel.addEventListener('change', (e) => {
        const idx = Number(e.target.value);
        if (Number.isFinite(idx)) {
          onPersonaSelected(idx);
          render();
        }
      });
    }

    const assetSel = document.getElementById('p2m-asset-module-select');
    if (assetSel) {
      assetSel.addEventListener('change', (e) => {
        state.selectedAssetModuleId = e.target.value;
        state.autoMatchReason = 'manual';
        render();
      });
    }

    const modNameInput = document.getElementById('p2m-module-name');
    if (modNameInput) {
      modNameInput.addEventListener('input', (e) => {
        state.moduleName = e.target.value;
      });
    }

    const outModeSel = document.getElementById('p2m-output-mode');
    if (outModeSel) {
      outModeSel.addEventListener('change', (e) => {
        state.assetOutputMode = e.target.value;
        render();
      });
    }

    const loreActSel = document.getElementById('p2m-lore-activation');
    if (loreActSel) {
      loreActSel.addEventListener('change', (e) => {
        state.alwaysActive = e.target.value === 'always';
        render();
      });
    }

    const orderInput = document.getElementById('p2m-insert-order');
    if (orderInput) {
      orderInput.addEventListener('input', (e) => {
        state.insertOrder = Number(e.target.value) || 100;
      });
    }

    const extraKwInput = document.getElementById('p2m-extra-keywords');
    if (extraKwInput) {
      extraKwInput.addEventListener('input', (e) => {
        state.extraKeywords = e.target.value;
      });
    }

    const maxHInput = document.getElementById('p2m-img-max-height');
    if (maxHInput) {
      maxHInput.addEventListener('input', (e) => {
        state.imageMaxHeight = Number(e.target.value) || 420;
      });
    }

    const bindCheck = (id, key) => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('change', (e) => {
          state[key] = Boolean(e.target.checked);
        });
      }
    };
    bindCheck('p2m-hide-invalid-assets', 'hideInvalidAssets');
    bindCheck('p2m-strict-scene-match', 'strictSceneMatch');
    bindCheck('p2m-disable-source-mod', 'disableSourceModuleInChats');
    bindCheck('p2m-replace-user', 'replaceUser');
    bindCheck('p2m-npc-guard', 'addNpcGuard');
    bindCheck('p2m-include-note', 'includeNote');
    bindCheck('p2m-include-icon', 'includePersonaIcon');
    bindCheck('p2m-replace-regex-user', 'replaceUserInRegex');
    bindCheck('p2m-enable-global', 'enableGlobally');

    const stripBlockerEl = document.getElementById('p2m-strip-user-blockers');
    if (stripBlockerEl) {
      stripBlockerEl.addEventListener('change', (e) => {
        state.stripUserBlockers = Boolean(e.target.checked);
        render();
      });
    }

    const chatSearch = document.getElementById('p2m-chat-search');
    if (chatSearch) {
      chatSearch.addEventListener('input', (e) => {
        const pos = e.target.selectionStart;
        state.chatSearch = e.target.value;
        render();
        const nextEl = document.getElementById('p2m-chat-search');
        if (nextEl) {
          nextEl.focus();
          if (typeof pos === 'number') nextEl.setSelectionRange(pos, pos);
        }
      });
    }

    const pickCurrentBtn = document.getElementById('p2m-pick-current-chat');
    if (pickCurrentBtn) {
      pickCurrentBtn.addEventListener('click', () => {
        const key = getCurrentChatKey();
        if (key) {
          state.targetChatKeys.add(key);
          render();
        }
      });
    }

    const clearChatsBtn = document.getElementById('p2m-clear-chats');
    if (clearChatsBtn) {
      clearChatsBtn.addEventListener('click', () => {
        state.targetChatKeys.clear();
        render();
      });
    }

    document.querySelectorAll('.p2m-chat-chk').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        const key = e.target.getAttribute('data-chat-key');
        if (!key) return;
        if (e.target.checked) state.targetChatKeys.add(key);
        else state.targetChatKeys.delete(key);
        render();
      });
    });

    document.querySelectorAll('.p2m-select-char-all').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const ci = Number(e.target.getAttribute('data-char-index'));
        const ch = state.db && state.db.characters && state.db.characters[ci];
        if (!ch || !Array.isArray(ch.chats)) return;
        const keys = ch.chats.map((_, chi) => `${ci}:${chi}`);
        const allSelected = keys.every((k) => state.targetChatKeys.has(k));
        for (const k of keys) {
          if (allSelected) state.targetChatKeys.delete(k);
          else state.targetChatKeys.add(k);
        }
        render();
      });
    });

    const runBtn = document.getElementById('p2m-run-btn');
    if (runBtn) {
      runBtn.addEventListener('click', () => handleConvertAndApply());
    }

    document.querySelectorAll('.p2m-resync-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const pKey = e.target.getAttribute('data-pkey');
        if (pKey) handleQuickResync(pKey);
      });
    });

    document.querySelectorAll('.p2m-del-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const pKey = e.target.getAttribute('data-pkey');
        const modId = e.target.getAttribute('data-mod-id');
        if (!pKey || !modId) return;
        if (state.confirmDeleteModId !== modId) {
          state.confirmDeleteModId = modId;
          render();
          return;
        }
        state.confirmDeleteModId = '';
        handleDeleteGeneratedModule(pKey, modId);
      });
    });
  }

  async function openPluginUI() {
    try {
      await api.showContainer('fullscreen');
      await loadAllData();
    } catch (err) {
      console.error(`[${PLUGIN_ID}] UI open error:`, err);
    }
  }

  async function initPlugin() {
    try {
      const iconSvg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>';

      if (typeof api.registerSetting === 'function') {
        await api.registerSetting(
          '페르소나 → NPC 모듈 변환기',
          openPluginUI,
          iconSvg,
          'html',
          `${PLUGIN_ID}_setting`
        );
      }

      if (typeof api.registerButton === 'function') {
        await api.registerButton(
          {
            name: '페르소나 → NPC 모듈',
            icon: iconSvg,
            iconType: 'html',
            location: 'action',
            id: `${PLUGIN_ID}_action_btn`,
          },
          openPluginUI
        );
      }
    } catch (err) {
      console.error(`[${PLUGIN_ID}] init error:`, err);
    }
  }

  initPlugin();
})();
