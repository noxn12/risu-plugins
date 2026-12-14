//@name persona_to_npc_module
//@display-name 페르소나 → NPC 모듈 변환기
//@api 3.0
//@version 1.6.0
//@update-url https://raw.githubusercontent.com/noxn12/risu-plugins/main/persona-to-npc-module.js
//@description 유저 페르소나와 페르소나 에셋 모듈을 NPC 모듈 또는 전용 에셋봇으로 변환하고, 메인/보조 모델로 세계관 적응·설정을 자동 보완합니다.

(() => {
  'use strict';

  const PLUGIN_ID = 'persona_to_npc_module';
  const STORAGE_KEY_LINKS = 'p2m_persona_asset_links_v1';
  const STORAGE_KEY_GENERATED = 'p2m_generated_modules_v1';
  const STORAGE_KEY_BOTS = 'p2m_generated_bots_v1';
  const MODULE_MARKER_PREFIX = '[p2m:';
  const BOT_MARKER_PREFIX = '[p2m-bot:';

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
      `[Scene-Matching Rules for ${npcName}'s Images]`,
      `- Accuracy STRICTLY overrides variety: repeating the exact matching image is always better than picking an off-scene one.`,
      `- Match the actual physical action, posture, and attire state described in the current scene—NOT a passing facial reaction.`,
      `- While an adult/intimate physical act or specific pose is actively taking place: select ONLY from the matching act/pose keywords for what is literally happening right now. Do NOT fall back to plain everyday emotion keywords (e.g., smiling, blushing, admiring, angry, shy) while that act is ongoing.`,
      `- During ordinary conversation or non-intimate daily scenes: select ONLY from everyday emotion/reaction keywords. Never pick undressed, pose, or adult-act keywords during ordinary scenes.`,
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

  const DEPTH_DECORATOR_LINE_RE = /^\s*@@(?:depth|reverse_depth|instruct_depth)\b[^\r\n]*$/gim;
  const ORIGINAL_MACRO_LINE_RE = /^\s*\{\{\s*original\s*\}\}\s*$/gim;
  const DYNAMIC_CBS_RE =
    /\{\{\s*(?:random|pick|roll|rollp|time|date|isotime|isodate|unixtime|idle_duration|lastmessage|lastmessageid|lastcharmessage|lastusermessage|chat_index|message_count|previous_chat_log|history)\b[^}]*\}\}/gi;

  /**
   * 프롬프트 캐싱 방해 요소(@@depth 데코레이터 및 단독 {{original}} 줄) 제거
   */
  function stripDepthDecoratorsForCache(text) {
    const src = String(text ?? '');
    if (!src) return { text: '', removedCount: 0 };
    const depthMatches = src.match(DEPTH_DECORATOR_LINE_RE) || [];
    const origMatches = src.match(ORIGINAL_MACRO_LINE_RE) || [];
    const removedCount = depthMatches.length + origMatches.length;
    if (removedCount === 0) return { text: src, removedCount: 0 };

    const cleaned = src
      .replace(DEPTH_DECORATOR_LINE_RE, '')
      .replace(ORIGINAL_MACRO_LINE_RE, '')
      .replace(/^\s*\n+/, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return { text: cleaned, removedCount };
  }

  /**
   * 연동 에셋 모듈의 로어북에서 캐시 깨짐 위험 요소(@@depth, 동적 CBS)를 사전 스캔
   */
  function scanAssetModuleCacheRisks(assetModule) {
    if (!assetModule || !Array.isArray(assetModule.lorebook)) {
      return { depthCount: 0, dynamicCbs: [] };
    }
    let depthCount = 0;
    const cbsSet = new Set();
    for (const entry of assetModule.lorebook) {
      if (!entry || typeof entry.content !== 'string') continue;
      const dm = entry.content.match(DEPTH_DECORATOR_LINE_RE);
      if (dm) depthCount += dm.length;
      const cm = entry.content.match(DYNAMIC_CBS_RE);
      if (cm) {
        for (const token of cm) cbsSet.add(token.trim());
      }
    }
    return { depthCount, dynamicCbs: Array.from(cbsSet) };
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
    const aiSupplement = String(options.npcAiSupplement || '').trim();
    if (aiSupplement) {
      lines.push('');
      lines.push(`[NPC Roleplay & Speech Guide - ${npcName}]`);
      lines.push(aiSupplement);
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
    let strippedDepthCount = 0;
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
          // 3) 캐시 친화 모드: @@depth / 단독 {{original}} 제거해 앞쪽 고정 위치에 캐싱
          if (options.cacheFriendly !== false && typeof entry.content === 'string') {
            const depthRes = stripDepthDecoratorsForCache(entry.content);
            entry.content = depthRes.text;
            strippedDepthCount += depthRes.removedCount;
          }
          // 4) 상황 일치 강화 (SFW/NSFW 분리 + 억지 다양성 제거)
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
            `Available Everyday / Emotion ASSET_NAME values (use ONLY in casual / everyday scenes):`,
            classified.sfw.join(', '),
            '',
            `Available Intense / Mature Situation ASSET_NAME values (use ONLY when the scene specifically calls for them; do NOT mix everyday emotion images during those moments):`,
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
        strippedDepthCount,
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

  /**
   * 유저 페르소나 + 연동 에셋 모듈을 독립된 전용 에셋봇(RisuAI Character 객체)으로 빌드
   * 기존 봇을 업데이트할 때는 기존 채팅 기록(existingChar.chats)을 100% 보존함.
   */
  function buildStandaloneAssetBot({
    persona,
    personaKey,
    assetModule,
    existingChar,
    options,
  }) {
    const botName = String(options.botName || persona.name || '에셋봇').trim() || '에셋봇';
    const chaId = (existingChar && existingChar.chaId) || generateUuid();
    const info = inspectAssetModule(assetModule);
    const effectiveMode =
      options.assetOutputMode === 'auto'
        ? info.recommendedMode
        : options.assetOutputMode || 'npc_safe';

    const rawPrompt = String(persona.personaPrompt || '').trim();
    const rawNote = String(persona.note || '').trim();
    const processedPrompt = options.replaceUser
      ? replaceUserPlaceholders(rawPrompt, botName)
      : rawPrompt;
    const processedNote = options.replaceUser
      ? replaceUserPlaceholders(rawNote, botName)
      : rawNote;

    const descParts = [];
    if (processedPrompt) {
      descParts.push(processedPrompt);
    } else {
      descParts.push(`Name: ${botName}`);
    }
    if (options.includeNote && processedNote) {
      descParts.push(`[Additional Note]\n${processedNote}`);
    }
    const botAiSupplement = String(options.botAiSupplement || '').trim();
    if (botAiSupplement) {
      descParts.push(`[Speech, Dynamics & Narrative Guide]\n${botAiSupplement}`);
    }
    const finalDesc = descParts.join('\n\n').trim();

    const globalLore = [];
    const customscript = [];
    const additionalAssets = [];
    let backgroundHTML = '';
    let triggerscript = [];
    let lowLevelAccess = false;
    let strippedBlockerCount = 0;
    let strippedDepthCount = 0;
    let hardenedRegexCount = 0;

    const sourceAssets =
      assetModule && Array.isArray(assetModule.assets)
        ? safeClone(assetModule.assets).filter((a) => Array.isArray(a) && a.length >= 2 && a[1])
        : [];
    const hasIcon = Boolean(persona.icon && String(persona.icon).trim());
    const shouldAddIcon = hasIcon && (options.includePersonaIcon || sourceAssets.length === 0);

    if (effectiveMode === 'preserve' && assetModule) {
      for (const item of sourceAssets) {
        const aName = String(item[0] || '').trim();
        const aPath = String(item[1] || '').trim();
        const aExt = item[2] ? String(item[2]) : inferExtension(aPath);
        if (aName && aPath) additionalAssets.push([aName, aPath, aExt]);
      }
      if (shouldAddIcon) {
        const iconName = `${botName}_portrait`;
        if (!additionalAssets.some((a) => a[0] === iconName)) {
          additionalAssets.push([iconName, String(persona.icon), inferExtension(persona.icon)]);
        }
      }

      if (Array.isArray(assetModule.lorebook)) {
        let appliedStrictScene = false;
        for (const entry of safeClone(assetModule.lorebook)) {
          if (!entry || typeof entry !== 'object') continue;
          if (options.stripUserBlockers !== false && typeof entry.content === 'string') {
            const stripped = stripUserAssetBlockers(entry.content);
            entry.content = stripped.text;
            strippedBlockerCount += stripped.removed.length;
          }
          if (options.replaceUser) {
            if (typeof entry.content === 'string') {
              entry.content = replaceUserPlaceholders(entry.content, botName);
            }
            if (typeof entry.key === 'string') {
              entry.key = replaceUserPlaceholders(entry.key, botName);
            }
            if (typeof entry.secondkey === 'string') {
              entry.secondkey = replaceUserPlaceholders(entry.secondkey, botName);
            }
          }
          if (options.cacheFriendly !== false && typeof entry.content === 'string') {
            const depthRes = stripDepthDecoratorsForCache(entry.content);
            entry.content = depthRes.text;
            strippedDepthCount += depthRes.removedCount;
          }
          if (options.strictSceneMatch !== false && isLikelyAssetGuideLore(entry)) {
            entry.content = applyStrictSceneRuleToLore(entry.content, botName);
            appliedStrictScene = true;
          }
          globalLore.push(entry);
        }
        if (options.strictSceneMatch !== false && !appliedStrictScene && additionalAssets.length > 0) {
          globalLore.push(
            createLoreEntry({
              comment: `[에셋 상황 일치 규칙] ${botName}`,
              content: buildStrictSceneMatchRule(botName),
              key: '',
              insertorder: 98,
              alwaysActive: true,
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
              script.in = replaceUserPlaceholders(script.in, botName);
            }
            if (typeof script.out === 'string') {
              script.out = replaceUserPlaceholders(script.out, botName);
            }
          }
          clonedRegex.push(script);
        }
        if (options.hideInvalidAssets !== false && additionalAssets.length > 0) {
          const hardened = hardenPreserveAssetRegex(clonedRegex, additionalAssets);
          customscript.push(...hardened.scripts);
          hardenedRegexCount = hardened.hardenedCount;
        } else {
          customscript.push(...clonedRegex);
        }
      }

      if (typeof assetModule.backgroundEmbedding === 'string') {
        backgroundHTML = assetModule.backgroundEmbedding;
      }
      if (Array.isArray(assetModule.trigger)) {
        triggerscript = safeClone(assetModule.trigger);
      }
      if (assetModule.lowLevelAccess) {
        lowLevelAccess = true;
      }
    } else {
      const slug = makeSafeSlug(botName + '_' + chaId.slice(0, 6));
      const assetPrefix = `p2b_${slug}_`;
      const tagName = makeSafeTagName(botName);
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
        additionalAssets.push([assetPrefix + cleanName, aPath, aExt]);
      }

      if (exposedAssetNames.length > 0) {
        const maxHeight = Math.max(120, Math.min(900, Number(options.imageMaxHeight) || 420));
        const classified = classifyAssetNames(exposedAssetNames);
        const hasSplitGroups =
          options.strictSceneMatch !== false &&
          classified.sfw.length > 0 &&
          classified.nsfw.length > 0;

        const guideLines = [
          `[Asset Display Rules for ${botName}]`,
          `Whenever ${botName} appears, speaks, or changes emotion/pose in the scene, output ONE matching image tag on its own line using the exact format:`,
          `[IMG:${tagName}:ASSET_NAME]`,
          '',
        ];

        if (hasSplitGroups) {
          guideLines.push(
            `Available Everyday / Emotion ASSET_NAME values (use ONLY in casual / everyday scenes):`,
            classified.sfw.join(', '),
            '',
            `Available Intense / Mature Situation ASSET_NAME values (use ONLY when the scene specifically calls for them; do NOT mix everyday emotion images during those moments):`,
            classified.nsfw.join(', '),
            ''
          );
        } else {
          guideLines.push(
            `Available ASSET_NAME values for ${botName} (use ONLY names from this list):`,
            exposedAssetNames.join(', '),
            ''
          );
        }

        guideLines.push(
          `Rules:`,
          `- Replace ASSET_NAME with an exact entry from the list above.`,
          `- Example: [IMG:${tagName}:${exposedAssetNames[0]}]`,
          `- Never invent asset names not in the list.`
        );

        if (options.strictSceneMatch !== false) {
          guideLines.push('', buildStrictSceneMatchRule(botName));
        }

        globalLore.push(
          createLoreEntry({
            comment: `[에셋 출력식] ${botName}`,
            content: guideLines.join('\n'),
            key: '',
            insertorder: 99,
            alwaysActive: true,
          })
        );

        const safeWhitelist =
          options.hideInvalidAssets !== false ? buildAssetWhitelistGroup(exposedAssetNames) : '';
        if (safeWhitelist) {
          customscript.push({
            comment: `[에셋 렌더링] ${botName}`,
            in: `\\[IMG:${escapeRegex(tagName)}:\\s*(${safeWhitelist})${EXT_OPT_RE_STR}\\s*\\]`,
            out: `<div class="p2m-npc-box"><img class="p2m-npc-img" src="{{raw::${assetPrefix}$1}}" alt="${escapeHtml(botName)} - $1" /></div>`,
            type: 'editdisplay',
            flag: 'gi',
            ableFlag: true,
          });
          customscript.push({
            comment: `[빈 에셋 숨김] ${botName}`,
            in: `\\[IMG:${escapeRegex(tagName)}:[^\\]\\r\\n]+\\]`,
            out: '',
            type: 'editdisplay',
            flag: 'gi',
            ableFlag: true,
          });
          hardenedRegexCount = 1;
        } else {
          customscript.push({
            comment: `[에셋 렌더링] ${botName}`,
            in: `\\[IMG:${escapeRegex(tagName)}:\\s*([^\\]\\r\\n]+?)${EXT_OPT_RE_STR}\\s*\\]`,
            out: `<div class="p2m-npc-box"><img class="p2m-npc-img" src="{{raw::${assetPrefix}$1}}" alt="${escapeHtml(botName)} - $1" /></div>`,
            type: 'editdisplay',
            flag: 'gi',
            ableFlag: true,
          });
        }

        backgroundHTML = [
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

    const botImage = hasIcon
      ? String(persona.icon)
      : additionalAssets.length > 0
      ? additionalAssets[0][1]
      : '';

    const defaultGreeting = `*${botName}이(가) {{user}} 쪽을 바라보며 시선을 맞춘다.*`;
    const firstMessage = String(options.botFirstMessage || '').trim() || defaultGreeting;
    const scenario = String(options.botScenario || '').trim();
    const systemPrompt = String(options.botSystemPrompt || '').trim();

    const linkedInfo = assetModule ? `연동 에셋 모듈: ${assetModule.name}` : '에셋 모듈 미연동';
    const creatorNotes = [
      `유저 페르소나 '${persona.name || botName}'에서 자동 생성된 전용 에셋봇 (${linkedInfo})`,
      `${BOT_MARKER_PREFIX}${personaKey}]`,
    ].join('\n');

    // 기존 봇 업데이트 시 기존 채팅 목록과 채팅 페이지 100% 보존
    const preservedChats =
      existingChar && Array.isArray(existingChar.chats) && existingChar.chats.length > 0
        ? safeClone(existingChar.chats)
        : [
            {
              message: [],
              note: '',
              name: 'Chat 1',
              localLore: [],
              fmIndex: -1,
              id: generateUuid(),
              modules:
                assetModule && assetModule.cjs && String(assetModule.cjs).trim()
                  ? [assetModule.id]
                  : [],
            },
          ];

    const baseChar = existingChar
      ? safeClone(existingChar)
      : {
          type: 'character',
          emotionImages: [],
          bias: [],
          viewScreen: 'none',
          sdData: [],
          utilityBot: false,
          exampleMessage: '',
          replaceGlobalNote: '',
          alternateGreetings: [],
          tags: ['PersonaBot'],
          creator: 'Persona Converter',
          characterVersion: '1.0',
          personality: '',
          firstMsgIndex: -1,
          loreSettings: {
            tokenBudget: 4096,
            scanDepth: 6,
            recursiveScanning: false,
            fullWordMatching: false,
          },
          loreExt: {},
          additionalText: '',
          ttsMode: 'none',
          ttsSpeech: '',
          voicevoxConfig: {},
          oaiVoice: '',
          supaMemory: false,
          newGenData: {
            prompt: '',
            negative: '',
            instructions: '',
            emotionInstructions: '',
          },
          license: '',
          largePortrait: Boolean(persona.largePortrait),
          hideApiKey: true,
          defaultVariables: '',
        };

    const charObj = {
      ...baseChar,
      type: 'character',
      chaId,
      name: botName,
      image: botImage,
      desc: finalDesc,
      firstMessage,
      scenario,
      systemPrompt,
      creatorNotes,
      globalLore,
      customscript,
      triggerscript,
      additionalAssets,
      backgroundHTML,
      // 기존 봇 업데이트 시에도 tokenBudget이 4096 미만이면 상향해 로어북 탈락(removed_block) 방지
      loreSettings: {
        ...(baseChar.loreSettings || {
          scanDepth: 6,
          recursiveScanning: false,
          fullWordMatching: false,
        }),
        tokenBudget: Math.max(
          4096,
          Number(baseChar.loreSettings && baseChar.loreSettings.tokenBudget) || 0
        ),
      },
      lowLevelAccess,
      chats: preservedChats,
      chatPage:
        existingChar && typeof existingChar.chatPage === 'number' ? existingChar.chatPage : 0,
    };

    return {
      character: charObj,
      summary: {
        chaId,
        botName,
        effectiveMode,
        assetCount: additionalAssets.length,
        loreCount: globalLore.length,
        regexCount: customscript.length,
        strippedBlockerCount,
        strippedDepthCount,
        hardenedRegexCount,
        hasCjsFallback: Boolean(assetModule && assetModule.cjs && String(assetModule.cjs).trim()),
      },
    };
  }

  function upsertCharacterInDatabase(db, charObj, { placeAtTop = true } = {}) {
    if (!Array.isArray(db.characters)) db.characters = [];
    if (!Array.isArray(db.characterOrder)) db.characterOrder = [];

    const existingIdx = db.characters.findIndex((c) => c && c.chaId === charObj.chaId);
    const isUpdate = existingIdx !== -1;
    if (isUpdate) {
      db.characters[existingIdx] = charObj;
    } else {
      db.characters.push(charObj);
    }

    // characterOrder에 chaId가 없으면 추가 (폴더 내부까지 검사)
    const existsInOrder = (list) =>
      list.some((item) => {
        if (typeof item === 'string') return item === charObj.chaId;
        if (item && typeof item === 'object' && Array.isArray(item.data)) {
          return item.data.includes(charObj.chaId);
        }
        return false;
      });

    if (!existsInOrder(db.characterOrder)) {
      if (placeAtTop) db.characterOrder.unshift(charObj.chaId);
      else db.characterOrder.push(charObj.chaId);
    }

    return { isUpdate };
  }

  function removeCharacterFromDatabase(db, chaId) {
    if (Array.isArray(db.characters)) {
      db.characters = db.characters.filter((c) => c && c.chaId !== chaId);
    }
    if (Array.isArray(db.characterOrder)) {
      db.characterOrder = db.characterOrder
        .filter((item) => item !== chaId)
        .map((item) => {
          if (item && typeof item === 'object' && Array.isArray(item.data)) {
            return { ...item, data: item.data.filter((id) => id !== chaId) };
          }
          return item;
        });
    }
  }

  /**
   * 대상 캐릭터/채팅방의 세계관 설정(desc, scenario, 상시 로어북, 최근 흐름)을
   * 토큰 과다 없이 핵심만 안전하게 발췌
   */
  function truncateText(text, maxChars) {
    const s = String(text || '').trim();
    if (!s || s.length <= maxChars) return s;
    return s.slice(0, maxChars).trimEnd() + '\n...(이하 생략)';
  }

  function extractTargetWorldContext(charObj, chatObj) {
    if (!charObj || typeof charObj !== 'object') return null;

    const botName = String(charObj.name || '대상 봇').trim() || '대상 봇';
    const parts = [];
    parts.push(`대상 봇 이름: ${botName}`);

    const desc = truncateText(charObj.desc || '', 2200);
    if (desc) {
      parts.push(`[세계관 / 봇 설정]\n${desc}`);
    }

    const scenario = truncateText(charObj.scenario || '', 800);
    if (scenario) {
      parts.push(`[시나리오]\n${scenario}`);
    }

    // 상시 활성화 로어북 중 세계관 핵심만 최대 1400자 발췌
    let usedLoreCount = 0;
    if (Array.isArray(charObj.globalLore) && charObj.globalLore.length > 0) {
      const loreSnippets = [];
      let totalLen = 0;
      for (const entry of charObj.globalLore) {
        if (!entry || !entry.alwaysActive || typeof entry.content !== 'string') continue;
        const c = entry.content.trim();
        if (!c) continue;
        // 순수 에셋 키워드 목록 로어북은 세계관과 무관하므로 건너뜀
        if (/image\s+keyword\s+list|asset_name|\[img:/i.test(c)) continue;
        const remain = 1400 - totalLen;
        if (remain <= 80) break;
        const title = entry.comment ? `(${entry.comment}) ` : '';
        const chunk = truncateText(title + c, Math.min(remain, 500));
        loreSnippets.push(chunk);
        totalLen += chunk.length;
        usedLoreCount++;
      }
      if (loreSnippets.length > 0) {
        parts.push(`[주요 세계관 로어북]\n${loreSnippets.join('\n---\n')}`);
      }
    }

    // 선택한 채팅방의 최근 메시지 2개(상황 파악용)
    let usedRecentCount = 0;
    if (chatObj && Array.isArray(chatObj.message) && chatObj.message.length > 0) {
      const recent = chatObj.message
        .slice(-2)
        .map((m) => {
          if (!m || typeof m.data !== 'string') return '';
          const roleLabel = m.role === 'user' ? '{{user}}' : botName;
          return `${roleLabel}: ${truncateText(m.data, 350)}`;
        })
        .filter(Boolean);
      if (recent.length > 0) {
        usedRecentCount = recent.length;
        parts.push(`[최근 채팅 흐름 참고]\n${recent.join('\n')}`);
      }
    }

    return {
      botName,
      chatName: chatObj && chatObj.name ? String(chatObj.name) : '',
      summaryText: parts.join('\n\n'),
      stats: {
        hasDesc: Boolean(desc),
        hasScenario: Boolean(scenario),
        usedLoreCount,
        usedRecentCount,
      },
    };
  }

  /**
   * AI 보완 요청 메시지 배열(OpenAIChat[]) 생성
   * targetType: 'module' (NPC 모듈용 보완 + 세계관 적응) | 'bot' (전용 1:1 에셋봇용 보완)
   */
  function buildAiEnhancementMessages({
    targetType,
    persona,
    assetInfo,
    worldContext,
    userInstruction,
  }) {
    const charName = String((persona && persona.name) || '캐릭터').trim() || '캐릭터';
    const rawPrompt = replaceUserPlaceholders(
      String((persona && persona.personaPrompt) || '').trim(),
      charName
    );
    const rawNote = replaceUserPlaceholders(
      String((persona && persona.note) || '').trim(),
      charName
    );
    const sampleAssets =
      assetInfo && Array.isArray(assetInfo.assetNames) && assetInfo.assetNames.length > 0
        ? assetInfo.assetNames.slice(0, 30).join(', ')
        : '(없음)';
    const extraReq = String(userInstruction || '').trim();

    if (targetType === 'bot') {
      const systemMsg = [
        'You are an expert RisuAI character card designer.',
        'Your task is to enrich a user persona into a vivid, standalone 1:1 roleplay character bot while strictly preserving every canonical fact from the original persona.',
        'Respond ONLY using the exact XML tags requested below. Do not add markdown fences or commentary outside the tags.',
        'Write all content in natural Korean unless the original persona is exclusively in another language.',
      ].join(' ');

      const userMsg = [
        `[캐릭터 이름]`,
        charName,
        '',
        `[원본 페르소나 설정]`,
        rawPrompt || '(설정 비어 있음)',
        rawNote ? `\n[추가 메모]\n${rawNote}` : '',
        '',
        `[보유 에셋 일부 참고]`,
        sampleAssets,
        extraReq ? `\n[사용자 추가 요청]\n${extraReq}` : '',
        '',
        '위 원본 설정을 절대 훼손하거나 모순되지 않게 유지하면서, 1:1 롤플레이 봇으로 서사력과 캐릭터성이 살아나도록 아래 5개 XML 태그 형식으로 보완 내용을 작성해 줘:',
        '',
        '<REPORT>',
        '(사용자에게 보여줄 보완 요약 3줄:\n- 보존한 고유 설정: ...\n- 보완한 서사·말투 포인트: ...\n- 첫 메시지·시나리오 연출 의도: ...)',
        '</REPORT>',
        '<SUPPLEMENT>',
        '(원본 설정 아래에 덧붙일 보강 내용: 말투·1인칭·호칭 규칙, 대표 대사 예시 3줄, 성격의 이면/갈등 요소, {{user}}와의 관계 발전 흐름. 400~700자 내외로 간결하고 밀도 있게)',
        '</SUPPLEMENT>',
        '<FIRST_MESSAGE>',
        '(1:1 채팅 시작 시 바로 몰입할 수 있는 생생한 첫 메시지. 지문과 대사 포함, {{user}}가 자연스럽게 응답할 여지를 남길 것. 3~6문장)',
        '</FIRST_MESSAGE>',
        '<SCENARIO>',
        '({{user}}와 마주한 현재 배경·상황 요약 2~3문장)',
        '</SCENARIO>',
        '<SYSTEM_PROMPT>',
        '(캐릭터 말투·성격 일관성 유지를 위한 짧은 행동 지침 2~3줄)',
        '</SYSTEM_PROMPT>',
      ]
        .filter((line) => line !== undefined)
        .join('\n');

      return [
        { role: 'system', content: systemMsg },
        { role: 'user', content: userMsg },
      ];
    }

    // NPC 모듈봇 모드 (대상 채팅방 세계관이 지정되면 페르소나 고유성을 100% 보존한 세계관 적응 레이어 생성)
    const hasWorld = Boolean(worldContext && worldContext.summaryText);
    const systemMsg = hasWorld
      ? [
          'You are an expert RisuAI NPC module writer specializing in seamless world integration.',
          'CRITICAL RULE — PRESERVE CORE IDENTITY: Never alter, overwrite, erase, or contradict the persona\'s core identity, name, personality, speech style, appearance, core background, or values.',
          'Instead, create ONLY a thin, natural "World Integration Layer" that explains how this exact persona exists, fits in, and interacts within the target chatbot\'s world without breaking either the persona\'s essence or the target world\'s tone.',
          'Respond ONLY using the exact XML tags requested below. Do not add markdown fences or commentary outside the tags.',
          'Write in natural Korean unless the original persona is exclusively in another language.',
        ].join(' ')
      : [
          'You are an expert RisuAI NPC module writer.',
          'CRITICAL RULE: Strictly preserve the persona\'s core identity, personality, background, and speech style without altering them.',
          'Create concise supplemental roleplay guidelines so the persona works naturally as an independent NPC inside other chatbots without overshadowing the main story.',
          'Respond ONLY using the exact XML tags requested below. Do not add markdown fences or commentary outside the tags.',
          'Write in natural Korean unless the original persona is exclusively in another language.',
        ].join(' ');

    const userLines = [
      `[NPC 이름]`,
      charName,
      '',
      `[원본 페르소나 설정 — 절대 변경·훼손 금지]`,
      rawPrompt || '(설정 비어 있음)',
      rawNote ? `\n[추가 메모]\n${rawNote}` : '',
      '',
      `[보유 에셋 일부 참고]`,
      sampleAssets,
    ];

    if (hasWorld) {
      userLines.push(
        '',
        `[합류할 대상 채팅방 / 세계관 정보]`,
        worldContext.summaryText
      );
    }

    if (extraReq) {
      userLines.push('', `[사용자 추가 요청]`, extraReq);
    }

    if (hasWorld) {
      userLines.push(
        '',
        `위 원본 페르소나의 고유한 성격·출신·가치관·외모·말투는 절대 건드리지 말고 그대로 유지한 채, '${worldContext.botName}' 세계관에 위화감 없이 자연스럽게 녹아들 수 있도록 아래 3개 XML 태그로 보강 설정과 반영 요약을 작성해 줘:`,
        '',
        '<REPORT>',
        '(사용자에게 보여줄 세계관 반영 리포트 3~4줄:\n- 보존한 페르소나 고유 설정: ...\n- 대상 세계관에서 반영한 요소: ...\n- 부여한 세계관 내 위치·역할·합류 방식: ...)',
        '</REPORT>',
        '<SUPPLEMENT>',
        '(원본 설정 아래에 덧붙여질 세계관 적응 & 연기 가이드 — 400~650자 내외로 간결하게:\n1. 이 세계관에서의 위치·신분·역할 및 원래 배경과의 자연스러운 연결고리(원래 출신/정체성을 지우지 말 것)\n2. 대상 세계관의 주요 규칙·상황·인물들과 엮이는 접점 및 자연스러운 등장/합류 방식\n3. 고유 성격을 살린 말투·1인칭·호칭 규칙과 이 세계관 분위기에 맞춘 대표 대사 예시 2~3줄\n4. {{user}}와의 자연스러운 관계 시작점 및 상호작용 태도)',
        '</SUPPLEMENT>',
        '<KEYWORDS>',
        '(키워드 활성화 시 쓸 만한 별명·성씨·이 세계관에서의 직함/호칭 3~5개를 쉼표로 구분, 본명 제외)',
        '</KEYWORDS>'
      );
    } else {
      userLines.push(
        '',
        '위 원본 설정은 그대로 유지된 상태로 아래에 덧붙여질 NPC 보강 지침과 요약을 작성해 줘. 다른 채팅방(시뮬봇/세계관 봇)에 들어가도 병풍이 되지 않고 자연스럽게 어울리도록 아래 3개 XML 태그로 답해 줘:',
        '',
        '<REPORT>',
        '(사용자에게 보여줄 보완 리포트 2~3줄:\n- 보존한 페르소나 고유 설정: ...\n- 새로 보완한 말투·등장 포인트: ...)',
        '</REPORT>',
        '<SUPPLEMENT>',
        '(1. 말투·어미·1인칭·대표 대사 예시 2~3줄 / 2. 다른 세계관 장면에 자연스럽게 합류·등장하는 행동 패턴 / 3. {{user}} 및 타 캐릭터와의 상호작용 태도. 300~550자 내외로 핵심만)',
        '</SUPPLEMENT>',
        '<KEYWORDS>',
        '(키워드 활성화 시 쓸 만한 별명·성씨·호칭 3~5개를 쉼표로 구분, 이름 자체는 제외)',
        '</KEYWORDS>'
      );
    }

    return [
      { role: 'system', content: systemMsg },
      { role: 'user', content: userLines.filter((line) => line !== undefined).join('\n') },
    ];
  }

  function extractXmlTag(text, tagName) {
    const re = new RegExp(`<${tagName}>([\\s\\S]*?)<\\/${tagName}>`, 'i');
    const m = String(text || '').match(re);
    return m ? m[1].trim() : '';
  }

  function parseAiEnhancementResponse(rawText, targetType) {
    const cleaned = String(rawText || '')
      .replace(/^```(?:xml|json|markdown|text)?\s*/i, '')
      .replace(/\s*```\s*$/i, '')
      .trim();

    const report = extractXmlTag(cleaned, 'REPORT');
    const supplement = extractXmlTag(cleaned, 'SUPPLEMENT');
    if (targetType === 'bot') {
      const firstMessage = extractXmlTag(cleaned, 'FIRST_MESSAGE');
      const scenario = extractXmlTag(cleaned, 'SCENARIO');
      const systemPrompt = extractXmlTag(cleaned, 'SYSTEM_PROMPT');
      const hasAnyTag = Boolean(report || supplement || firstMessage || scenario || systemPrompt);
      return {
        report,
        supplement: hasAnyTag ? supplement : cleaned,
        firstMessage,
        scenario,
        systemPrompt,
        parsedByTag: hasAnyTag,
      };
    }

    const keywords = extractXmlTag(cleaned, 'KEYWORDS');
    const hasAnyTag = Boolean(report || supplement || keywords);
    return {
      report,
      supplement: hasAnyTag ? supplement : cleaned,
      keywords,
      parsedByTag: hasAnyTag,
    };
  }

  function extractLlmText(res) {
    if (res === null || res === undefined) {
      throw new Error('모델 응답이 비어 있습니다.');
    }
    if (typeof res === 'string') {
      return res;
    }
    if (typeof res === 'object') {
      if (res.type === 'fail' || res.type === 'error') {
        throw new Error(String(res.result || res.error || res.message || '모델 호출 실패'));
      }
      if (typeof res.result === 'string') return res.result;
      if (typeof res.text === 'string') return res.text;
      if (typeof res.content === 'string') return res.content;
      if (
        Array.isArray(res.choices) &&
        res.choices[0] &&
        res.choices[0].message &&
        typeof res.choices[0].message.content === 'string'
      ) {
        return res.choices[0].message.content;
      }
    }
    throw new Error('모델 응답에서 텍스트를 추출하지 못했습니다.');
  }

  // 테스트/외부 검증용 export (Node/CommonJS 환경에서만 작동, RisuAI 브라우저에는 영향 없음)
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      replaceUserPlaceholders,
      countUserPlaceholders,
      stripUserAssetBlockers,
      scanAssetModuleUserBlockers,
      stripDepthDecoratorsForCache,
      scanAssetModuleCacheRisks,
      classifyAssetNames,
      applyStrictSceneRuleToLore,
      buildAssetWhitelistGroup,
      hardenPreserveAssetRegex,
      findBestAssetModule,
      inspectAssetModule,
      buildNpcModule,
      buildStandaloneAssetBot,
      applyModuleToDatabase,
      removeModuleFromDatabase,
      upsertCharacterInDatabase,
      removeCharacterFromDatabase,
      extractTargetWorldContext,
      buildAiEnhancementMessages,
      parseAiEnhancementResponse,
      extractLlmText,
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
    activeTab: 'module', // 'module' | 'bot'
    db: null,
    currentChar: null,
    selectedPersonaIndex: 0,
    selectedAssetModuleId: '',
    autoMatchReason: 'none',
    moduleName: '',
    botName: '',
    botFirstMessage: '',
    botScenario: '',
    botSystemPrompt: '',
    botPlaceAtTop: true,
    aiModelMode: 'submodel', // 'submodel' (보조 모델) | 'model' (메인 모델)
    aiWorldTarget: 'auto', // 'auto' | 'none' | `char:${charIndex}`
    aiUserInstruction: '',
    npcAiSupplement: '',
    botAiSupplement: '',
    aiLastReport: null, // { targetType, modelLabel, worldBotName, worldChatName, worldStats, reportText, filledFields, rawResponse, createdAt }
    showAiRawResponse: false,
    isAiGenerating: false,
    assetOutputMode: 'auto', // 'auto' | 'preserve' | 'npc_safe'
    alwaysActive: true,
    extraKeywords: '',
    insertOrder: 100,
    replaceUser: true,
    stripUserBlockers: true,
    hideInvalidAssets: true,
    strictSceneMatch: true,
    cacheFriendly: true,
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
    generatedBotsMap: {},
    statusMessage: '',
    statusType: 'info', // 'info' | 'success' | 'error'
    confirmDeleteModId: '',
    confirmDeleteBotId: '',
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
        'characterOrder',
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
      state.generatedBotsMap = await storageGetJson(STORAGE_KEY_BOTS, {});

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

  function findExistingGeneratedBot(personaKey, charsOverride) {
    const chars = Array.isArray(charsOverride)
      ? charsOverride
      : state.db && Array.isArray(state.db.characters)
      ? state.db.characters
      : [];
    const meta = state.generatedBotsMap[personaKey];
    if (meta && meta.chaId) {
      const byId = chars.find((c) => c && c.chaId === meta.chaId);
      if (byId) return byId;
    }
    const marker = `${BOT_MARKER_PREFIX}${personaKey}]`;
    return chars.find((c) => c && typeof c.creatorNotes === 'string' && c.creatorNotes.includes(marker)) || null;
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

    // 2) 기존에 이 페르소나로 만든 NPC 모듈 / 전용 에셋봇이 있으면 설정 불러오기
    const existingMod = findExistingGeneratedModule(personaKey);
    const existingBot = findExistingGeneratedBot(personaKey);
    const savedMeta = state.generatedMap[personaKey];
    const savedBotMeta = state.generatedBotsMap[personaKey];

    state.moduleName = existingMod ? existingMod.name : `[NPC] ${persona.name || '이름 없음'}`;
    state.botName = existingBot ? existingBot.name : persona.name || '이름 없음';
    state.botFirstMessage = existingBot
      ? existingBot.firstMessage || ''
      : (savedBotMeta && savedBotMeta.botFirstMessage) || '';
    state.botScenario = existingBot
      ? existingBot.scenario || ''
      : (savedBotMeta && savedBotMeta.botScenario) || '';
    state.botSystemPrompt = existingBot
      ? existingBot.systemPrompt || ''
      : (savedBotMeta && savedBotMeta.botSystemPrompt) || '';
    state.npcAiSupplement =
      (savedMeta && savedMeta.options && savedMeta.options.npcAiSupplement) || '';
    state.botAiSupplement = (savedBotMeta && savedBotMeta.botAiSupplement) || '';
    state.confirmDeleteModId = '';
    state.confirmDeleteBotId = '';
    if (savedMeta && savedMeta.options) {
      state.assetOutputMode = savedMeta.options.assetOutputMode || 'auto';
      state.alwaysActive = savedMeta.options.alwaysActive !== false;
      state.extraKeywords = savedMeta.options.extraKeywords || '';
      state.insertOrder = savedMeta.options.insertOrder ?? 100;
      state.replaceUser = savedMeta.options.replaceUser !== false;
      state.stripUserBlockers = savedMeta.options.stripUserBlockers !== false;
      state.hideInvalidAssets = savedMeta.options.hideInvalidAssets !== false;
      state.strictSceneMatch = savedMeta.options.strictSceneMatch !== false;
      state.cacheFriendly = savedMeta.options.cacheFriendly !== false;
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
      state.cacheFriendly = true;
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
    if (Array.isArray(freshDb.characterOrder)) {
      payload.characterOrder = freshDb.characterOrder;
    }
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
        'characterOrder',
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
        cacheFriendly: state.cacheFriendly,
        disableSourceModuleInChats: state.disableSourceModuleInChats,
        replaceUserInRegex: state.replaceUserInRegex,
        addNpcGuard: state.addNpcGuard,
        includeNote: state.includeNote,
        includePersonaIcon: state.includePersonaIcon,
        imageMaxHeight: state.imageMaxHeight,
        npcAiSupplement: state.npcAiSupplement,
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
      if (summary.strippedDepthCount > 0) extraBadges.push(`@@depth 제거(캐시 최적화)`);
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
        'characterOrder',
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

  async function handleCreateOrUpdateStandaloneBot() {
    const persona = getSelectedPersona();
    if (!persona) {
      setStatus('전용 에셋봇으로 만들 유저 페르소나를 먼저 선택해 주세요.', 'error');
      render();
      return;
    }

    state.isBusy = true;
    render();

    try {
      await safeRequestPermission('db');
      const freshDb = await api.getDatabase([
        'personas',
        'modules',
        'enabledModules',
        'characters',
        'characterOrder',
        'selectedPersona',
      ]);
      if (!freshDb) {
        throw new Error('DB를 불러오지 못했습니다. 권한을 확인해 주세요.');
      }

      const freshPersonas = Array.isArray(freshDb.personas) ? freshDb.personas : [];
      const freshPersona = freshPersonas[state.selectedPersonaIndex] || persona;
      const personaKey = getPersonaKey(freshPersona, state.selectedPersonaIndex);
      const freshModules = Array.isArray(freshDb.modules) ? freshDb.modules : [];
      const freshChars = Array.isArray(freshDb.characters) ? freshDb.characters : [];
      const assetModule = state.selectedAssetModuleId
        ? freshModules.find((m) => m && m.id === state.selectedAssetModuleId) || null
        : null;

      const existingBot = findExistingGeneratedBot(personaKey, freshChars);

      const options = {
        botName: state.botName,
        botFirstMessage: state.botFirstMessage,
        botScenario: state.botScenario,
        botSystemPrompt: state.botSystemPrompt,
        assetOutputMode: state.assetOutputMode,
        replaceUser: state.replaceUser,
        stripUserBlockers: state.stripUserBlockers,
        hideInvalidAssets: state.hideInvalidAssets,
        strictSceneMatch: state.strictSceneMatch,
        cacheFriendly: state.cacheFriendly,
        replaceUserInRegex: state.replaceUserInRegex,
        includeNote: state.includeNote,
        includePersonaIcon: state.includePersonaIcon,
        imageMaxHeight: state.imageMaxHeight,
        botAiSupplement: state.botAiSupplement,
      };

      const { character: builtChar, summary } = buildStandaloneAssetBot({
        persona: freshPersona,
        personaKey,
        assetModule,
        existingChar: existingBot,
        options,
      });

      const upsertRes = upsertCharacterInDatabase(freshDb, builtChar, {
        placeAtTop: state.botPlaceAtTop,
      });

      await commitDatabase(freshDb);
      state.db = freshDb;

      if (state.selectedAssetModuleId) {
        state.savedLinks[personaKey] = state.selectedAssetModuleId;
      } else {
        delete state.savedLinks[personaKey];
      }
      await storageSetJson(STORAGE_KEY_LINKS, state.savedLinks);

      state.generatedBotsMap[personaKey] = {
        chaId: builtChar.chaId,
        personaName: freshPersona.name || '이름 없음',
        botName: builtChar.name,
        assetModuleId: state.selectedAssetModuleId || '',
        assetModuleName: assetModule ? assetModule.name : '',
        botFirstMessage: state.botFirstMessage,
        botScenario: state.botScenario,
        botSystemPrompt: state.botSystemPrompt,
        botAiSupplement: state.botAiSupplement,
        updatedAt: new Date().toISOString(),
      };
      await storageSetJson(STORAGE_KEY_BOTS, state.generatedBotsMap);

      const actionText = upsertRes.isUpdate ? '업데이트 (기존 채팅 보존)' : '신규 생성';
      const extras = [];
      if (summary.strippedBlockerCount > 0) extras.push(`금지 문구 ${summary.strippedBlockerCount}건 제거`);
      if (summary.strippedDepthCount > 0) extras.push('@@depth 제거(캐시 최적화)');
      if (summary.hardenedRegexCount > 0) extras.push('빈 에셋 자동 숨김 적용');
      if (summary.hasCjsFallback) extras.push('CJS 모듈 자동 연결');
      const extraText = extras.length > 0 ? `, ${extras.join(', ')}` : '';
      setStatus(
        `완료! 전용 에셋봇 '${summary.botName}' ${actionText} (에셋 ${summary.assetCount}개, 로어북 ${summary.loreCount}개, 정규식 ${summary.regexCount}개${extraText}) — 이제 캐릭터 목록에서 바로 1:1 채팅을 시작할 수 있습니다!`,
        'success'
      );
    } catch (err) {
      setStatus(`에셋봇 생성 중 오류: ${err && err.message ? err.message : String(err)}`, 'error');
    } finally {
      state.isBusy = false;
      render();
    }
  }

  async function handleQuickResyncBot(personaKey) {
    if (!state.db || !Array.isArray(state.db.personas)) return;
    const pIdx = state.db.personas.findIndex((p, i) => getPersonaKey(p, i) === personaKey);
    if (pIdx === -1) {
      setStatus('원본 페르소나를 DB에서 찾을 수 없습니다.', 'error');
      render();
      return;
    }
    onPersonaSelected(pIdx, { preserveStatus: true });
    await handleCreateOrUpdateStandaloneBot();
  }

  async function invokeRisuModel({ messages, mode }) {
    if (typeof api.runLLMModel === 'function') {
      const res = await api.runLLMModel({
        messages,
        mode,
        allowPlugins: true,
      });
      return extractLlmText(res);
    }
    if (typeof api.requestChatData === 'function') {
      const res = await api.requestChatData({ formated: messages }, mode);
      return extractLlmText(res);
    }
    throw new Error(
      '현재 RisuAI/포크 버전에서 플러그인 LLM 호출 API(runLLMModel)를 찾을 수 없습니다.'
    );
  }

  function resolveAiWorldTarget() {
    if (state.aiWorldTarget === 'none') return null;

    // 직접 봇 선택 (char:인덱스)
    if (state.aiWorldTarget && state.aiWorldTarget.startsWith('char:')) {
      const ci = Number(state.aiWorldTarget.slice(5));
      if (!Number.isFinite(ci)) return null;
      // 해당 봇에 체크된 채팅방이 있으면 그 채팅방, 없으면 현재 chatPage 참고
      let chi = null;
      if (state.targetChatKeys && state.targetChatKeys.size > 0) {
        for (const k of state.targetChatKeys) {
          if (k.startsWith(`${ci}:`)) {
            chi = Number(k.split(':')[1]);
            break;
          }
        }
      }
      return { ci, chi };
    }

    // auto: 4번에서 체크한 첫 번째 채팅방의 봇 -> 없으면 현재 열린 봇
    if (state.targetChatKeys && state.targetChatKeys.size > 0) {
      const first = state.targetChatKeys.values().next().value;
      if (first) {
        const [ciStr, chiStr] = String(first).split(':');
        return { ci: Number(ciStr), chi: Number(chiStr) };
      }
    }
    const curKey = getCurrentChatKey();
    if (curKey) {
      const [ciStr, chiStr] = curKey.split(':');
      return { ci: Number(ciStr), chi: Number(chiStr) };
    }
    return null;
  }

  function resolveAiWorldContext() {
    if (!state.db || !Array.isArray(state.db.characters)) return null;
    const target = resolveAiWorldTarget();
    if (!target || !Number.isFinite(target.ci)) return null;
    const charObj = state.db.characters[target.ci];
    if (!charObj) return null;
    let chatObj = null;
    if (Array.isArray(charObj.chats) && charObj.chats.length > 0) {
      const idx =
        target.chi !== null && Number.isFinite(target.chi) && charObj.chats[target.chi]
          ? target.chi
          : typeof charObj.chatPage === 'number' && charObj.chats[charObj.chatPage]
          ? charObj.chatPage
          : 0;
      chatObj = charObj.chats[idx] || null;
    }
    return extractTargetWorldContext(charObj, chatObj);
  }

  function indexedBotsOptionList(characters, currentChatKey) {
    if (!Array.isArray(characters)) return '';
    const currentCi =
      currentChatKey && currentChatKey.includes(':') ? Number(currentChatKey.split(':')[0]) : -1;

    const list = characters
      .map((ch, ci) => ({ ch, ci }))
      .filter(({ ch }) => ch && typeof ch === 'object');

    // 현재 열린 봇을 맨 위로 정렬
    list.sort((a, b) => {
      const aCur = a.ci === currentCi ? 1 : 0;
      const bCur = b.ci === currentCi ? 1 : 0;
      return bCur - aCur;
    });

    return list
      .map(({ ch, ci }) => {
        const val = `char:${ci}`;
        const name = ch.name || `봇 #${ci + 1}`;
        const curBadge = ci === currentCi ? ' (현재 봇)' : '';
        const selected = state.aiWorldTarget === val ? 'selected' : '';
        return `<option value="${escapeHtml(val)}" ${selected}>${escapeHtml(name + curBadge)}</option>`;
      })
      .join('');
  }

  async function handleAiEnhance() {
    const persona = getSelectedPersona();
    if (!persona) {
      setStatus('먼저 보완할 유저 페르소나를 선택해 주세요.', 'error');
      render();
      return;
    }

    const targetType = state.activeTab === 'bot' ? 'bot' : 'module';
    const modeLabel = state.aiModelMode === 'model' ? '메인 모델' : '보조 모델';
    const worldContext = targetType === 'module' ? resolveAiWorldContext() : null;

    state.isAiGenerating = true;
    setStatus(
      `${modeLabel}로 ${
        targetType === 'bot'
          ? '전용 에셋봇'
          : worldContext
          ? `'${worldContext.botName}' 세계관 맞춤 NPC 모듈`
          : 'NPC 모듈'
      } 보완 내용을 생성 중입니다... (잠시만 기다려 주세요)`,
      'info'
    );
    render();

    try {
      const modules = state.db && Array.isArray(state.db.modules) ? state.db.modules : [];
      const selectedAssetMod = state.selectedAssetModuleId
        ? modules.find((m) => m && m.id === state.selectedAssetModuleId) || null
        : null;
      const assetInfo = inspectAssetModule(selectedAssetMod);

      const messages = buildAiEnhancementMessages({
        targetType,
        persona,
        assetInfo,
        worldContext,
        userInstruction: state.aiUserInstruction,
      });

      const rawText = await invokeRisuModel({
        messages,
        mode: state.aiModelMode,
      });

      const parsed = parseAiEnhancementResponse(rawText, targetType);
      const filledFields = [];

      if (targetType === 'bot') {
        if (parsed.supplement) {
          state.botAiSupplement = parsed.supplement;
          filledFields.push('보강 설정');
        }
        if (parsed.firstMessage) {
          state.botFirstMessage = parsed.firstMessage;
          filledFields.push('첫 메시지');
        }
        if (parsed.scenario) {
          state.botScenario = parsed.scenario;
          filledFields.push('시나리오');
        }
        if (parsed.systemPrompt) {
          state.botSystemPrompt = parsed.systemPrompt;
          filledFields.push('행동 지침');
        }
        setStatus(
          `${modeLabel} 보완 완료! 보강 설정·첫 메시지·시나리오·행동 지침이 자동으로 채워졌습니다. 확인 후 아래 생성/업데이트 버튼을 눌러 적용하세요.`,
          'success'
        );
      } else {
        if (parsed.supplement) {
          state.npcAiSupplement = parsed.supplement;
          filledFields.push('세계관·연기 보강');
        }
        if (parsed.keywords) {
          state.extraKeywords = parsed.keywords;
          filledFields.push(`키워드(${parsed.keywords})`);
        }
        setStatus(
          `${modeLabel} 보완 완료! ${
            worldContext
              ? `'${worldContext.botName}' 세계관에 맞춘 NPC 적응 설정(고유 성격 보존)`
              : 'NPC 말투·등장 보강 지침'
          }${parsed.keywords ? '과 추천 키워드' : ''}가 채워졌습니다. 확인 후 아래 생성/업데이트 버튼을 눌러 적용하세요.`,
          'success'
        );
      }

      state.aiLastReport = {
        targetType,
        modelLabel: modeLabel,
        worldBotName: worldContext ? worldContext.botName : '',
        worldChatName: worldContext ? worldContext.chatName : '',
        worldStats: worldContext ? worldContext.stats : null,
        reportText: parsed.report || '',
        filledFields,
        rawResponse: String(rawText || ''),
        createdAt: new Date().toLocaleTimeString(),
      };
      state.showAiRawResponse = false;
    } catch (err) {
      setStatus(
        `AI 보완 실패 (${modeLabel}): ${err && err.message ? err.message : String(err)}`,
        'error'
      );
    } finally {
      state.isAiGenerating = false;
      render();
    }
  }

  async function handleDeleteGeneratedBot(personaKey, chaId) {
    state.isBusy = true;
    render();
    try {
      await safeRequestPermission('db');
      const freshDb = await api.getDatabase([
        'personas',
        'modules',
        'enabledModules',
        'characters',
        'characterOrder',
        'selectedPersona',
      ]);
      if (!freshDb) throw new Error('DB를 불러오지 못했습니다.');

      removeCharacterFromDatabase(freshDb, chaId);
      await commitDatabase(freshDb);

      state.db = freshDb;
      delete state.generatedBotsMap[personaKey];
      await storageSetJson(STORAGE_KEY_BOTS, state.generatedBotsMap);

      onPersonaSelected(state.selectedPersonaIndex, { preserveStatus: true });
      setStatus('생성된 전용 에셋봇을 캐릭터 목록에서 삭제했습니다.', 'success');
    } catch (err) {
      setStatus(`에셋봇 삭제 실패: ${err && err.message ? err.message : String(err)}`, 'error');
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
      .p2m-btn.ai {
        background: #4f46e5;
        border-color: #6366f1;
        color: #ffffff;
      }
      .p2m-btn.ai:hover:not(:disabled) {
        background: #4338ca;
      }
      .p2m-card.ai-card {
        border-color: #3b4270;
        background: linear-gradient(180deg, #1f2235 0%, #1b1e29 100%);
      }
      .p2m-ai-report {
        background: #141827;
        border: 1px solid #3c4678;
        border-radius: 9px;
        padding: 10px 12px;
        display: flex;
        flex-direction: column;
        gap: 6px;
        font-size: 12.5px;
      }
      .p2m-ai-report-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-weight: 700;
        color: #c7d2fe;
      }
      .p2m-ai-report-meta {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        font-size: 11px;
      }
      .p2m-ai-report-body {
        color: #e2e8f0;
        white-space: pre-wrap;
        word-break: break-word;
        line-height: 1.5;
        background: #0f1320;
        border: 1px solid #283052;
        border-radius: 7px;
        padding: 8px 10px;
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
      .p2m-tabs {
        display: flex;
        gap: 8px;
      }
      .p2m-tab {
        flex: 1;
        padding: 10px 14px;
        border-radius: 10px;
        border: 1px solid #2d3242;
        background: #1a1d26;
        color: #9ba3b8;
        font-size: 13.5px;
        font-weight: 700;
        cursor: pointer;
        transition: all 0.15s ease;
      }
      .p2m-tab:hover {
        background: #232836;
        color: #e2e8f0;
      }
      .p2m-tab.active {
        background: #1d3258;
        border-color: #3b82f6;
        color: #ffffff;
      }
      textarea {
        width: 100%;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid #353c50;
        background: #13161d;
        color: #f1f5f9;
        font-family: inherit;
        font-size: 13px;
        outline: none;
        resize: vertical;
        min-height: 68px;
      }
      textarea:focus {
        border-color: #60a5fa;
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
    const existingBot = selectedPersonaKey ? findExistingGeneratedBot(selectedPersonaKey) : null;
    const isBotTab = state.activeTab === 'bot';
    const selectableAssetModules = modules.filter((m) => m && !isGeneratedNpcModule(m));
    const selectedAssetMod = state.selectedAssetModuleId
      ? modules.find((m) => m && m.id === state.selectedAssetModuleId) || null
      : null;
    const assetInfo = inspectAssetModule(selectedAssetMod);
    const blockerScan = scanAssetModuleUserBlockers(selectedAssetMod);
    const cacheRiskScan = scanAssetModuleCacheRisks(selectedAssetMod);
    const userPlaceholderCount = selectedPersona
      ? countUserPlaceholders(selectedPersona.personaPrompt || '')
      : 0;

    const currentChatKey = getCurrentChatKey();
    const resolvedWorldCtx = !isBotTab ? resolveAiWorldContext() : null;
    const worldTargetOptionsHtml = indexedBotsOptionList(characters, currentChatKey);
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

    // 변환된 전용 에셋봇(1:1 캐릭터) 목록
    const generatedBotEntries = Object.entries(state.generatedBotsMap)
      .map(([pKey, meta]) => {
        const ch = characters.find((c) => c && c.chaId === meta.chaId);
        return { pKey, meta, ch };
      })
      .filter((item) => item.ch);

    const managedBotsHtml =
      generatedBotEntries.length === 0
        ? '<p class="p2m-hint">아직 생성된 전용 에셋봇이 없습니다. 위 버튼으로 1:1 캐릭터 봇을 만들어 보세요.</p>'
        : generatedBotEntries
            .map(({ pKey, meta, ch }) => {
              const aCount = Array.isArray(ch.additionalAssets) ? ch.additionalAssets.length : 0;
              const cCount = Array.isArray(ch.chats) ? ch.chats.length : 0;
              return `
                <div class="p2m-managed-item">
                  <div>
                    <div style="font-weight:700; color:#f8fafc;">${escapeHtml(ch.name)}</div>
                    <div class="p2m-managed-meta">
                      페르소나: ${escapeHtml(meta.personaName || '-')} · 에셋 ${aCount}개 · 채팅 ${cCount}개
                    </div>
                  </div>
                  <div class="p2m-toolbar">
                    <button type="button" class="p2m-btn sm p2m-resync-bot-btn" data-pkey="${escapeHtml(pKey)}" ${state.isBusy ? 'disabled' : ''}>재동기화</button>
                    <button type="button" class="p2m-btn sm danger p2m-del-bot-btn" data-pkey="${escapeHtml(pKey)}" data-cha-id="${escapeHtml(ch.chaId)}" ${state.isBusy ? 'disabled' : ''}>${
                      state.confirmDeleteBotId === ch.chaId ? '정말 삭제?' : '삭제'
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
            <h1>페르소나 → NPC 모듈 / 전용 에셋봇 변환기</h1>
            <p>유저 페르소나와 에셋 모듈을 다른 채팅용 NPC 모듈 또는 1:1 전용 에셋봇(캐릭터)으로 자동 변환합니다.</p>
          </div>
          <div class="p2m-header-actions">
            <button type="button" id="p2m-refresh-btn" class="p2m-btn" ${state.isBusy ? 'disabled' : ''}>새로고침</button>
            <button type="button" id="p2m-close-btn" class="p2m-btn">닫기</button>
          </div>
        </div>

        <div class="p2m-tabs">
          <button type="button" id="p2m-tab-module" class="p2m-tab ${!isBotTab ? 'active' : ''}">
            다른 채팅에 NPC 모듈로 넣기
          </button>
          <button type="button" id="p2m-tab-bot" class="p2m-tab ${isBotTab ? 'active' : ''}">
            전용 에셋봇(1:1 캐릭터) 바로 만들기
          </button>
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
                  isBotTab
                    ? existingBot
                      ? '<span class="p2m-badge amber">기존 전용 에셋봇 업데이트 모드 (채팅 보존)</span>'
                      : '<span class="p2m-badge green">신규 전용 에셋봇 생성</span>'
                    : existingMod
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
                    ${
                      cacheRiskScan.depthCount > 0 || cacheRiskScan.dynamicCbs.length > 0
                        ? `
                          <div class="p2m-blocker-box" style="border-color:#3b5280; background:#151d2e; color:#bfdbfe;">
                            <div><b>프롬프트 캐싱 진단</b></div>
                            ${
                              cacheRiskScan.depthCount > 0
                                ? `<div style="margin-top:3px;">• <code>@@depth</code> 데코레이터 ${cacheRiskScan.depthCount}건 감지 — ${
                                    state.cacheFriendly
                                      ? '<b style="color:#86efac;">캐시 친화 모드로 자동 제거되어 앞쪽 캐시 구간에 고정됩니다</b>'
                                      : '<span style="color:#fca5a5;">매 턴 뒤로 밀려 Gemini 4 데드존(2,049 tok)을 초과할 수 있습니다</span>'
                                  }</div>`
                                : ''
                            }
                            ${
                              cacheRiskScan.dynamicCbs.length > 0
                                ? `<div style="margin-top:3px; color:#fca5a5;">• 동적 CBS 매크로 감지 (${escapeHtml(
                                    cacheRiskScan.dynamicCbs.slice(0, 5).join(', ')
                                  )}) — 매 턴 텍스트가 바뀌어 캐시가 깨질 수 있으니 원본 로어북을 확인해 주세요.</div>`
                                : ''
                            }
                          </div>
                        `
                        : ''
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
                ${
                  isBotTab
                    ? `
                      <label class="p2m-label">
                        생성할 전용 에셋봇 이름
                        <input type="text" id="p2m-bot-name" value="${escapeHtml(state.botName)}" placeholder="캐릭터 이름" />
                      </label>
                    `
                    : `
                      <label class="p2m-label">
                        생성할 NPC 모듈 이름
                        <input type="text" id="p2m-module-name" value="${escapeHtml(state.moduleName)}" placeholder="[NPC] 페르소나 이름" />
                      </label>
                    `
                }
                <label class="p2m-label">
                  에셋 출력 방식
                  <select id="p2m-output-mode">
                    <option value="auto" ${state.assetOutputMode === 'auto' ? 'selected' : ''}>자동 추천 (가장 안전)</option>
                    <option value="preserve" ${state.assetOutputMode === 'preserve' ? 'selected' : ''}>원본 에셋 모듈 출력식 계승</option>
                    <option value="npc_safe" ${state.assetOutputMode === 'npc_safe' ? 'selected' : ''}>충돌 방지 전용 출력식 생성</option>
                  </select>
                </label>
              </div>
              <p class="p2m-hint">현재 적용 방식: ${escapeHtml(effectiveModeLabel)}</p>

              ${
                !isBotTab
                  ? `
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
                  `
                  : ''
              }

              ${
                !isBotTab && !state.alwaysActive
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
                      에셋 최대 높이 (px)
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
                <input type="checkbox" id="p2m-cache-friendly" ${state.cacheFriendly ? 'checked' : ''} />
                <span>캐시 친화 모드 (<code>@@depth</code> 제거로 Gemini/Claude 캐시 데드존 방어, 권장)</span>
              </label>
              ${
                !isBotTab
                  ? `
                    <label class="p2m-check">
                      <input type="checkbox" id="p2m-disable-source-mod" ${state.disableSourceModuleInChats ? 'checked' : ''} />
                      <span>적용한 채팅방에서 원본 에셋 모듈 자동 끄기 (중복 충돌 방지)</span>
                    </label>
                  `
                  : ''
              }
              <label class="p2m-check">
                <input type="checkbox" id="p2m-replace-user" ${state.replaceUser ? 'checked' : ''} />
                <span>설정·로어북 안의 <code>{{user}}</code>를 캐릭터 이름으로 자동 치환</span>
              </label>
              ${
                !isBotTab
                  ? `
                    <label class="p2m-check">
                      <input type="checkbox" id="p2m-npc-guard" ${state.addNpcGuard ? 'checked' : ''} />
                      <span>AI 혼동 방지용 NPC 역할 명시 헤더 자동 추가 (플레이어와 분리)</span>
                    </label>
                  `
                  : ''
              }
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
            <!-- AI 자동 보완 카드 (메인/보조 모델) -->
            <div class="p2m-card ai-card">
              <div class="p2m-card-title">
                <span>AI 자동 보완 (${isBotTab ? '에셋봇 서사·첫 메시지' : '세계관 맞춤 NPC 보완'})</span>
                <span class="p2m-badge">${state.aiModelMode === 'model' ? '메인 모델' : '보조 모델'}</span>
              </div>
              <div class="p2m-row">
                <label class="p2m-label">
                  사용할 RisuAI 모델
                  <select id="p2m-ai-model-mode" ${state.isAiGenerating ? 'disabled' : ''}>
                    <option value="submodel" ${state.aiModelMode === 'submodel' ? 'selected' : ''}>보조 모델 (submodel · 빠름)</option>
                    <option value="model" ${state.aiModelMode === 'model' ? 'selected' : ''}>메인 모델 (model · 고품질)</option>
                  </select>
                </label>
                <label class="p2m-label">
                  추가 보완 방향 (선택)
                  <input type="text" id="p2m-ai-instruction" value="${escapeHtml(state.aiUserInstruction)}" placeholder="예: 도도한 반말, 조력자 포지션" ${state.isAiGenerating ? 'disabled' : ''} />
                </label>
              </div>
              ${
                !isBotTab
                  ? `
                    <label class="p2m-label">
                      맞출 세계관 기준 봇 (페르소나 고유 설정은 보존하고 세계관 접점만 보완)
                      <select id="p2m-ai-world-target" ${state.isAiGenerating ? 'disabled' : ''}>
                        <option value="auto" ${state.aiWorldTarget === 'auto' ? 'selected' : ''}>자동 감지 ${
                          resolvedWorldCtx ? `(현재: ${escapeHtml(resolvedWorldCtx.botName)})` : '(선택된 봇 없음)'
                        }</option>
                        <option value="none" ${state.aiWorldTarget === 'none' ? 'selected' : ''}>세계관 미지정 (범용 NPC 보완)</option>
                        ${worldTargetOptionsHtml}
                      </select>
                    </label>
                  `
                  : ''
              }
              <div class="p2m-toolbar">
                <button type="button" id="p2m-ai-enhance-btn" class="p2m-btn ai" style="flex:1;" ${
                  state.isBusy || state.isAiGenerating || !selectedPersona ? 'disabled' : ''
                }>
                  ${
                    state.isAiGenerating
                      ? `${state.aiModelMode === 'model' ? '메인 모델' : '보조 모델'}로 보완 생성 중...`
                      : isBotTab
                      ? 'AI로 에셋봇 보완 (설정·첫 메시지·시나리오 자동 작성)'
                      : resolvedWorldCtx
                      ? `AI로 '${escapeHtml(resolvedWorldCtx.botName)}' 세계관 맞춤 보완 (고유 설정 보존)`
                      : 'AI로 NPC 설정 보완 (말투·대사 예시·등장 패턴 자동 작성)'
                  }
                </button>
                <button type="button" id="p2m-ai-clear-btn" class="p2m-btn sm" ${
                  state.isAiGenerating ? 'disabled' : ''
                }>보완 비우기</button>
              </div>
              ${
                state.aiLastReport && state.aiLastReport.targetType === (isBotTab ? 'bot' : 'module')
                  ? `
                    <div class="p2m-ai-report">
                      <div class="p2m-ai-report-head">
                        <span>AI 보완 결과 리포트 (${escapeHtml(state.aiLastReport.createdAt)})</span>
                        <button type="button" id="p2m-ai-toggle-raw" class="p2m-btn sm">${
                          state.showAiRawResponse ? '원문 숨기기' : 'AI 원문 보기'
                        }</button>
                      </div>
                      <div class="p2m-ai-report-meta">
                        <span class="p2m-badge">${escapeHtml(state.aiLastReport.modelLabel)}</span>
                        ${
                          state.aiLastReport.worldBotName
                            ? `<span class="p2m-badge green">세계관 기준: ${escapeHtml(
                                state.aiLastReport.worldBotName
                              )}${
                                state.aiLastReport.worldChatName
                                  ? ` (${escapeHtml(state.aiLastReport.worldChatName)})`
                                  : ''
                              }</span>`
                            : '<span class="p2m-badge">범용 모드</span>'
                        }
                        ${
                          state.aiLastReport.worldStats
                            ? `<span class="p2m-chip">참고함: ${
                                [
                                  state.aiLastReport.worldStats.hasDesc ? '봇 설정' : '',
                                  state.aiLastReport.worldStats.hasScenario ? '시나리오' : '',
                                  state.aiLastReport.worldStats.usedLoreCount > 0
                                    ? `세계관 로어북 ${state.aiLastReport.worldStats.usedLoreCount}개`
                                    : '',
                                  state.aiLastReport.worldStats.usedRecentCount > 0
                                    ? `최근 대화 ${state.aiLastReport.worldStats.usedRecentCount}개`
                                    : '',
                                ]
                                  .filter(Boolean)
                                  .join(' · ') || '기본 정보'
                              }</span>`
                            : ''
                        }
                        ${
                          state.aiLastReport.filledFields.length > 0
                            ? `<span class="p2m-chip">반영 항목: ${escapeHtml(
                                state.aiLastReport.filledFields.join(', ')
                              )}</span>`
                            : ''
                        }
                      </div>
                      ${
                        state.aiLastReport.reportText
                          ? `<div class="p2m-ai-report-body">${escapeHtml(state.aiLastReport.reportText)}</div>`
                          : '<p class="p2m-hint">AI가 별도 요약 태그 없이 보완 본문을 직접 생성했습니다. 아래 입력칸에서 내용을 확인하세요.</p>'
                      }
                      ${
                        state.showAiRawResponse
                          ? `<div class="p2m-preview" style="max-height:140px;">${escapeHtml(
                              state.aiLastReport.rawResponse
                            )}</div>`
                          : ''
                      }
                    </div>
                  `
                  : ''
              }
              <label class="p2m-label">
                ${
                  isBotTab
                    ? 'AI 보강 추가 설정 (원본 페르소나 아래에 덧붙여짐 · 직접 수정 가능)'
                    : 'AI 보강 세계관 적응 & NPC 연기 지침 (원본 페르소나는 건드리지 않고 아래에 덧붙여짐)'
                }
                <textarea id="p2m-ai-supplement" placeholder="${
                  isBotTab
                    ? '위 AI 보완 버튼을 누르면 말투 규칙·대사 예시·서사 갈등이 자동으로 채워집니다. (직접 입력도 가능)'
                    : '위 AI 보완 버튼을 누르면 페르소나 고유성을 유지한 채 대상 세계관에 자연스럽게 녹아드는 위치·접점·말투 지침이 채워집니다.'
                }">${escapeHtml(isBotTab ? state.botAiSupplement : state.npcAiSupplement)}</textarea>
              </label>
            </div>

            ${
              isBotTab
                ? `
                  <!-- 전용 에셋봇 4단계 -->
                  <div class="p2m-card" style="flex:1;">
                    <div class="p2m-card-title">
                      <span>4. 전용 에셋봇(1:1 캐릭터) 설정</span>
                      <span class="p2m-badge green">캐릭터 카드에 에셋 내장</span>
                    </div>
                    <p class="p2m-hint">
                      페르소나 설명은 캐릭터 기본 설정(Description)에, 에셋·출력식·정규식·CSS는 봇 카드에 통째로 내장되어 모듈을 따로 켤 필요 없이 바로 1:1 채팅을 시작할 수 있습니다.
                    </p>

                    <label class="p2m-label">
                      첫 메시지 (First Message — 비워두면 기본 인사말 자동 생성)
                      <textarea id="p2m-bot-first-msg" placeholder="예: *사비메이가 조용히 고개를 들어 {{user}}를 바라본다.* &quot;무슨 용무지?&quot;">${escapeHtml(
                        state.botFirstMessage
                      )}</textarea>
                    </label>

                    <label class="p2m-label">
                      시나리오 / 배경 상황 (선택)
                      <textarea id="p2m-bot-scenario" style="min-height:54px;" placeholder="예: {{user}}와 처음 마주친 저택의 응접실...">${escapeHtml(
                        state.botScenario
                      )}</textarea>
                    </label>

                    <label class="p2m-label">
                      추가 말투·행동 지침 / System Prompt (선택)
                      <textarea id="p2m-bot-sysprompt" style="min-height:54px;" placeholder="예: 고풍스럽고 당당한 어조로 말한다.">${escapeHtml(
                        state.botSystemPrompt
                      )}</textarea>
                    </label>

                    <label class="p2m-check" style="margin-top:4px;">
                      <input type="checkbox" id="p2m-bot-top" ${state.botPlaceAtTop ? 'checked' : ''} />
                      <span>새 에셋봇을 캐릭터 목록 맨 위에 배치 (바로 찾기 편함)</span>
                    </label>

                    <button type="button" id="p2m-create-bot-btn" class="p2m-btn primary" ${
                      state.isBusy || !selectedPersona ? 'disabled' : ''
                    }>
                      ${
                        state.isBusy
                          ? '처리 중...'
                          : existingBot
                          ? '전용 에셋봇 업데이트 (기존 채팅 유지)'
                          : '전용 에셋봇 생성 (바로 1:1 채팅 가능)'
                      }
                    </button>
                  </div>

                  <!-- 생성된 전용 에셋봇 관리 -->
                  <div class="p2m-card">
                    <div class="p2m-card-title">
                      <span>생성된 전용 에셋봇 관리</span>
                      <span class="p2m-badge">${generatedBotEntries.length}개</span>
                    </div>
                    <div class="p2m-managed-list">
                      ${managedBotsHtml}
                    </div>
                  </div>
                `
                : `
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
                `
            }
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

    const tabModBtn = document.getElementById('p2m-tab-module');
    if (tabModBtn) {
      tabModBtn.addEventListener('click', () => {
        state.activeTab = 'module';
        render();
      });
    }

    const tabBotBtn = document.getElementById('p2m-tab-bot');
    if (tabBotBtn) {
      tabBotBtn.addEventListener('click', () => {
        state.activeTab = 'bot';
        render();
      });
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

    const botNameInput = document.getElementById('p2m-bot-name');
    if (botNameInput) {
      botNameInput.addEventListener('input', (e) => {
        state.botName = e.target.value;
      });
    }

    const botFirstMsg = document.getElementById('p2m-bot-first-msg');
    if (botFirstMsg) {
      botFirstMsg.addEventListener('input', (e) => {
        state.botFirstMessage = e.target.value;
      });
    }

    const botScenario = document.getElementById('p2m-bot-scenario');
    if (botScenario) {
      botScenario.addEventListener('input', (e) => {
        state.botScenario = e.target.value;
      });
    }

    const botSysPrompt = document.getElementById('p2m-bot-sysprompt');
    if (botSysPrompt) {
      botSysPrompt.addEventListener('input', (e) => {
        state.botSystemPrompt = e.target.value;
      });
    }

    const aiModelSel = document.getElementById('p2m-ai-model-mode');
    if (aiModelSel) {
      aiModelSel.addEventListener('change', (e) => {
        state.aiModelMode = e.target.value === 'model' ? 'model' : 'submodel';
        render();
      });
    }

    const aiWorldSel = document.getElementById('p2m-ai-world-target');
    if (aiWorldSel) {
      aiWorldSel.addEventListener('change', (e) => {
        state.aiWorldTarget = e.target.value || 'auto';
        render();
      });
    }

    const aiInstInput = document.getElementById('p2m-ai-instruction');
    if (aiInstInput) {
      aiInstInput.addEventListener('input', (e) => {
        state.aiUserInstruction = e.target.value;
      });
    }

    const aiSuppInput = document.getElementById('p2m-ai-supplement');
    if (aiSuppInput) {
      aiSuppInput.addEventListener('input', (e) => {
        if (state.activeTab === 'bot') state.botAiSupplement = e.target.value;
        else state.npcAiSupplement = e.target.value;
      });
    }

    const aiEnhanceBtn = document.getElementById('p2m-ai-enhance-btn');
    if (aiEnhanceBtn) {
      aiEnhanceBtn.addEventListener('click', () => handleAiEnhance());
    }

    const aiClearBtn = document.getElementById('p2m-ai-clear-btn');
    if (aiClearBtn) {
      aiClearBtn.addEventListener('click', () => {
        if (state.activeTab === 'bot') {
          state.botAiSupplement = '';
        } else {
          state.npcAiSupplement = '';
        }
        state.aiLastReport = null;
        state.showAiRawResponse = false;
        setStatus('AI 보완 내용을 비웠습니다.', 'info');
        render();
      });
    }

    const aiToggleRawBtn = document.getElementById('p2m-ai-toggle-raw');
    if (aiToggleRawBtn) {
      aiToggleRawBtn.addEventListener('click', () => {
        state.showAiRawResponse = !state.showAiRawResponse;
        render();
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

    const cacheFriendlyEl = document.getElementById('p2m-cache-friendly');
    if (cacheFriendlyEl) {
      cacheFriendlyEl.addEventListener('change', (e) => {
        state.cacheFriendly = Boolean(e.target.checked);
        render();
      });
    }
    bindCheck('p2m-replace-user', 'replaceUser');
    bindCheck('p2m-npc-guard', 'addNpcGuard');
    bindCheck('p2m-include-note', 'includeNote');
    bindCheck('p2m-include-icon', 'includePersonaIcon');
    bindCheck('p2m-replace-regex-user', 'replaceUserInRegex');
    bindCheck('p2m-enable-global', 'enableGlobally');
    bindCheck('p2m-bot-top', 'botPlaceAtTop');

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

    const createBotBtn = document.getElementById('p2m-create-bot-btn');
    if (createBotBtn) {
      createBotBtn.addEventListener('click', () => handleCreateOrUpdateStandaloneBot());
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

    document.querySelectorAll('.p2m-resync-bot-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const pKey = e.target.getAttribute('data-pkey');
        if (pKey) handleQuickResyncBot(pKey);
      });
    });

    document.querySelectorAll('.p2m-del-bot-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const pKey = e.target.getAttribute('data-pkey');
        const chaId = e.target.getAttribute('data-cha-id');
        if (!pKey || !chaId) return;
        if (state.confirmDeleteBotId !== chaId) {
          state.confirmDeleteBotId = chaId;
          render();
          return;
        }
        state.confirmDeleteBotId = '';
        handleDeleteGeneratedBot(pKey, chaId);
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
