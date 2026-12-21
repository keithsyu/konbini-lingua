// 离线 Web Audio API 清脆音效 & Web Speech API 朗读封装

let audioCtx: AudioContext | null = null;

function withAudioContext(play: (ctx: AudioContext) => void) {
  if (typeof window === 'undefined') return;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return;

  if (!audioCtx) {
    audioCtx = new Ctx();
  }

  const ctx = audioCtx;
  if (ctx.state === 'suspended') {
    ctx
      .resume()
      .then(() => {
        play(ctx);
      })
      .catch(() => {});
    return;
  }

  play(ctx);
}

/** 解除迷雾 / 点亮词库时的清脆双音符风铃声 */
export function playUnlockChime() {
  withAudioContext((ctx) => {
    const now = ctx.currentTime;
    const freqs = [880, 1318.51]; // A5 -> E6 清脆五度音程

    freqs.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.065);

      gain.gain.setValueAtTime(0.001, now + idx * 0.065);
      gain.gain.exponentialRampToValueAtTime(0.16, now + idx * 0.065 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.065 + 0.32);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now + idx * 0.065);
      osc.stop(now + idx * 0.065 + 0.35);
    });
  });
}

/** 货架拿取商品放入购物篮时的轻快气泡音 */
export function playPickupPop() {
  withAudioContext((ctx) => {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(1040, now + 0.09);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.15, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + 0.18);
  });
}

/** 选项点击时的轻快便利店提示音 */
export function playChoiceClick() {
  withAudioContext((ctx) => {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.exponentialRampToValueAtTime(990, now + 0.08);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.12, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + 0.16);
  });
}

// 本地预生成 MP3 音频清单缓存与播放器（按关卡 Day 隔离缓存，优先播放本地 MP3，找不到或失败时回退 Web Speech API）
type AudioManifest = Record<string, Record<string, string>>;

let activeAudioDay = 1;
const manifestByDay: Record<number, AudioManifest> = {};
const manifestPromiseByDay: Record<number, Promise<AudioManifest | null> | undefined> = {};
let currentAudio: HTMLAudioElement | null = null;

/** 切换当前活跃关卡的音频清单编号（支持 Day 1 ~ Day N 多关卡无缝切换） */
export function setActiveAudioDay(day: number) {
  activeAudioDay = day;
}

/** 统一拼接 Vite BASE_URL，确保在本地、根域名及 GitHub Pages 子路径下资源均正常加载 */
export function withBase(path: string): string {
  const base = import.meta.env.BASE_URL || '/';
  const normalizedPath = path.replace(/^\/+/, '');
  if (base === './' || base === '.') {
    return `./${normalizedPath}`;
  }
  return `${base.replace(/\/+$/, '')}/${normalizedPath}`;
}

/** 预加载指定关卡的本地 MP3 映射清单（public/audio/day{day}/manifest.json） */
export function preloadAudioManifest(day = activeAudioDay): Promise<AudioManifest | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (manifestByDay[day]) return Promise.resolve(manifestByDay[day]);
  const existing = manifestPromiseByDay[day];
  if (existing) return existing;

  const url = withBase(`audio/day${day}/manifest.json`);
  const promise = fetch(url)
    .then((res) => {
      if (!res.ok) return null;
      return res.json() as Promise<AudioManifest>;
    })
    .then((data) => {
      if (data && typeof data === 'object') {
        manifestByDay[day] = data;
        return data;
      }
      return null;
    })
    .catch(() => null);

  manifestPromiseByDay[day] = promise;
  return promise;
}

function stopCurrentAudio() {
  if (!currentAudio) return;
  try {
    currentAudio.onended = null;
    currentAudio.onerror = null;
    currentAudio.pause();
    currentAudio.currentTime = 0;
  } catch {
    // 忽略静默失败
  }
  currentAudio = null;
}

// 当前活跃朗读状态（模块级强引用防止 GC，配合序列号与看门狗防止队列卡死）
let currentUtterance: SpeechSynthesisUtterance | null = null;
let pendingSpeakTimer: number | null = null;
let watchdogTimer: number | null = null;
let speakSeq = 0;

function clearSpeechTimers() {
  if (pendingSpeakTimer !== null) {
    window.clearTimeout(pendingSpeakTimer);
    pendingSpeakTimer = null;
  }
  if (watchdogTimer !== null) {
    window.clearTimeout(watchdogTimer);
    watchdogTimer = null;
  }
}

/** 停止当前正在进行的语音朗读（MP3 与 Web Speech）并重置队列 */
export function stopSpeech() {
  speakSeq += 1;
  clearSpeechTimers();
  stopCurrentAudio();
  currentUtterance = null;
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    window.speechSynthesis.resume();
  } catch {
    // 忽略静默失败
  }
}

export interface MissingVoiceInfo {
  requestedLang: string;
  normalizedLang: string;
  availableVoices: Array<{ name: string; lang: string; localService: boolean }>;
}

type MissingVoiceHandler = (info: MissingVoiceInfo) => void;

let missingVoiceHandler: MissingVoiceHandler | null = null;

/** 注册“浏览器缺少对应语言语音包”的全局 UI 提示回调 */
export function setMissingVoiceHandler(handler: MissingVoiceHandler | null) {
  missingVoiceHandler = handler;
}

/** 将简写或非标准语言代码映射为标准 BCP-47（例如 kr / kr-KR -> ko-KR） */
export function normalizeSpeechLang(lang: string): string {
  const cleaned = lang.trim().replace(/_/g, '-');
  const lower = cleaned.toLowerCase();

  if (lower === 'kr' || lower === 'kr-kr' || lower === 'ko') {
    return 'ko-KR';
  }
  if (lower === 'jp' || lower === 'jp-jp' || lower === 'ja') {
    return 'ja-JP';
  }
  if (lower === 'en') {
    return 'en-US';
  }
  return cleaned;
}

/** 从可用语音中筛选目标语言的最佳语音：严格优先系统本地语音（localService === true），避免在线语音超时卡死队列 */
function pickBestVoice(
  voices: SpeechSynthesisVoice[],
  normalizedLang: string
): SpeechSynthesisVoice | null {
  const targetFull = normalizedLang.toLowerCase();
  const targetPrefix = targetFull.split('-')[0];

  const candidates = voices.filter((v) => {
    const vLang = v.lang.trim().replace(/_/g, '-').toLowerCase();
    return vLang === targetFull || vLang.startsWith(`${targetPrefix}-`) || vLang === targetPrefix;
  });

  if (candidates.length === 0) return null;

  const scoreVoice = (v: SpeechSynthesisVoice): number => {
    const name = v.name.toLowerCase();
    const vLang = v.lang.trim().replace(/_/g, '-').toLowerCase();
    let score = 0;

    // 1. 最高优先级：系统本地离线语音，避免依赖外网导致队列堵死
    if (v.localService) {
      score += 100;
    } else {
      score -= 50;
    }

    // 2. 精确匹配完整区域码（如 ko-KR / ja-JP / en-US）
    if (vLang === targetFull) score += 20;

    // 3. 避免优先选需要联网的 Google / Online 语音
    if (name.includes('online')) score -= 30;
    if (name.includes('google')) score -= 25;

    // 4. 同为本地语音时，优先系统默认或 Microsoft 本地语音
    if (v.default) score += 10;
    if (v.localService && name.includes('microsoft')) score += 8;

    return score;
  };

  candidates.sort((a, b) => scoreVoice(b) - scoreVoice(a));
  return candidates[0];
}

/** 浏览器原生 Web Speech API 兜底朗读（本地语音优先 + 防队列假死 + 防 GC + 2 秒看门狗） */
function speakWithWebSpeech(
  cleanText: string,
  originalLang: string,
  normalizedLang: string,
  rate: number,
  mySeq: number,
  onEnd?: () => void
) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    onEnd?.();
    return;
  }

  const synth = window.speechSynthesis;

  const scheduleSpeak = () => {
    if (mySeq !== speakSeq) return;

    try {
      // 每次朗读前先取消并恢复队列，防止 Chrome/Edge 假死
      synth.cancel();
      synth.resume();
    } catch {
      // 忽略静默失败
    }

    // 延迟 50ms 再调用 speak()，避开 Chromium cancel() 后同步 speak() 卡死的 bug
    pendingSpeakTimer = window.setTimeout(() => {
      pendingSpeakTimer = null;
      if (mySeq !== speakSeq) return;

      try {
        const voices = synth.getVoices();
        const matched = pickBestVoice(voices, normalizedLang);

        if (voices.length > 0 && !matched) {
          const availableVoices = voices.map((v) => ({
            name: v.name,
            lang: v.lang,
            localService: v.localService,
          }));
          console.warn(
            `[KonbiniLingua TTS] 未检测到 "${normalizedLang}"（原始: "${originalLang}"）对应的语音包。当前浏览器可用语音列表 (${availableVoices.length}):`,
            availableVoices
          );
          missingVoiceHandler?.({
            requestedLang: originalLang,
            normalizedLang,
            availableVoices,
          });
        }

        const utterance = new SpeechSynthesisUtterance(cleanText);
        utterance.lang = normalizedLang;
        utterance.rate = rate;
        utterance.pitch = 1.0;

        if (matched) {
          utterance.voice = matched;
        }

        // 模块级强引用持有当前实例，防止播放中途被垃圾回收
        currentUtterance = utterance;

        let started = false;
        let finished = false;

        const cleanup = () => {
          if (watchdogTimer !== null) {
            window.clearTimeout(watchdogTimer);
            watchdogTimer = null;
          }
          if (currentUtterance === utterance) {
            currentUtterance = null;
          }
        };

        const finish = () => {
          if (finished) return;
          finished = true;
          cleanup();
          onEnd?.();
        };

        utterance.onstart = () => {
          if (mySeq !== speakSeq) return;
          started = true;
          if (watchdogTimer !== null) {
            window.clearTimeout(watchdogTimer);
            watchdogTimer = null;
          }
        };

        utterance.onend = () => {
          finish();
        };

        utterance.onerror = () => {
          finish();
        };

        // 2 秒看门狗：若 2 秒内未触发 onstart，强制 cancel() 解锁全局语音队列
        watchdogTimer = window.setTimeout(() => {
          watchdogTimer = null;
          if (mySeq !== speakSeq || started || finished) return;
          console.warn(
            `[KonbiniLingua TTS] 语音播放超时（2s 未启动），已自动 cancel 解锁队列。lang=${normalizedLang}, voice=${matched?.name ?? 'default'}`
          );
          try {
            synth.cancel();
            synth.resume();
          } catch {
            // 忽略静默失败
          }
          finish();
        }, 2000);

        synth.speak(utterance);
      } catch {
        currentUtterance = null;
        onEnd?.();
      }
    }, 50);
  };

  // 部分浏览器首次调用时 getVoices() 尚未就绪，短暂等待一次 voiceschanged 再选声
  if (synth.getVoices().length === 0) {
    let triggered = false;
    const onceSpeak = () => {
      if (triggered) return;
      triggered = true;
      synth.removeEventListener?.('voiceschanged', onceSpeak);
      scheduleSpeak();
    };
    synth.addEventListener?.('voiceschanged', onceSpeak);
    window.setTimeout(onceSpeak, 200);
    return;
  }

  scheduleSpeak();
}

/**
 * 按优先级依次尝试播放多个本地音频 URL（如优先播放 public/audio/symbols/{lang}/ 下的 .mp3/.ogg/.wav 真人单音，
 * 找不到时再回退到 edge-tts 生成的 warmup MP3，全部失败才回退 Web Speech API）
 */
export function playAudioCandidates(
  urls: string[],
  fallbackText: string,
  fallbackLang: string,
  rate = 0.85,
  onEnd?: () => void
) {
  if (typeof window === 'undefined') {
    onEnd?.();
    return;
  }

  const validUrls = urls.filter(Boolean);
  const mySeq = ++speakSeq;
  clearSpeechTimers();
  stopCurrentAudio();
  currentUtterance = null;

  try {
    window.speechSynthesis?.cancel();
  } catch {
    // 忽略静默失败
  }

  const tryNext = (index: number) => {
    if (mySeq !== speakSeq) return;

    if (index >= validUrls.length) {
      const normalizedLang = normalizeSpeechLang(fallbackLang);
      speakWithWebSpeech(fallbackText.trim(), fallbackLang, normalizedLang, rate, mySeq, onEnd);
      return;
    }

    const audio = new Audio(validUrls[index]);
    audio.preload = 'auto';
    currentAudio = audio;

    let settled = false;
    const finishMp3 = () => {
      if (settled) return;
      settled = true;
      if (currentAudio === audio) {
        currentAudio = null;
      }
      onEnd?.();
    };

    const failAndNext = () => {
      if (settled) return;
      settled = true;
      if (currentAudio === audio) {
        currentAudio = null;
      }
      if (mySeq !== speakSeq) return;
      tryNext(index + 1);
    };

    audio.onended = finishMp3;
    audio.onerror = failAndNext;

    const playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        failAndNext();
      });
    }
  };

  tryNext(0);
}

/** 直接按指定路径播放独立本地 MP3（如 warmup 符号音频），加载/播放失败时才回退 speakText */
export function playAudioFile(
  mp3Url: string,
  fallbackText: string,
  fallbackLang: string,
  rate = 0.85,
  onEnd?: () => void
) {
  playAudioCandidates([mp3Url], fallbackText, fallbackLang, rate, onEnd);
}

const preloadedWarmupUrls = new Set<string>();

/** 预加载当前语言的微热身 MP3 到浏览器缓存，让手机点击零延迟出声 */
export function preloadWarmupAudio(langCode: string, audioIds: string[]) {
  if (typeof window === 'undefined' || audioIds.length === 0) return;

  const warm = (manifest: AudioManifest | null) => {
    const warmupMap = manifest?._warmup;
    if (!warmupMap) return;
    for (const rawId of audioIds) {
      const id = rawId.trim().toLowerCase();
      const url = warmupMap[`${langCode}:${id}`];
      if (!url) continue;
      const fullUrl = withBase(url);
      if (preloadedWarmupUrls.has(fullUrl)) continue;
      preloadedWarmupUrls.add(fullUrl);
      try {
        const audio = new Audio(fullUrl);
        audio.preload = 'auto';
        audio.load();
      } catch {
        // 忽略静默失败
      }
    }
  };

  const day = activeAudioDay;
  if (manifestByDay[day]) {
    warm(manifestByDay[day]);
  } else {
    preloadAudioManifest(day).then(warm);
  }
}

/** 播放热身符号音频：优先查当前关卡 manifest._warmup 一步直连（0 次 404），缺失时才回退 */
export function playWarmupAudio(
  langCode: string,
  audioId: string,
  fallbackText: string,
  speechLang: string,
  rate = 0.85,
  onEnd?: () => void
) {
  const normalizedId = audioId.trim().toLowerCase();
  const key = `${langCode}:${normalizedId}`;
  const day = activeAudioDay;

  const runWithManifest = (manifest: AudioManifest | null) => {
    const mappedUrl = manifest?._warmup?.[key];
    if (mappedUrl) {
      playAudioCandidates([withBase(mappedUrl)], fallbackText, speechLang, rate, onEnd);
      return;
    }
    playAudioCandidates(
      [
        withBase(`audio/symbols/${langCode}/${normalizedId}.mp3`),
        withBase(`audio/day${day}/warmup_${langCode}_${normalizedId}.mp3`),
      ],
      fallbackText,
      speechLang,
      rate,
      onEnd
    );
  };

  if (manifestByDay[day]) {
    runWithManifest(manifestByDay[day]);
    return;
  }

  preloadAudioManifest(day).then(runWithManifest);
}

/** 统一朗读入口：优先播放预生成的本地 MP3，找不到或播放失败时回退到浏览器 speechSynthesis */
export function speakText(
  text: string,
  lang: string,
  rate = 0.92,
  onEnd?: () => void
) {
  if (typeof window === 'undefined') {
    onEnd?.();
    return;
  }
  const cleanText = text.trim();
  if (!cleanText) {
    onEnd?.();
    return;
  }

  const normalizedLang = normalizeSpeechLang(lang);
  const mySeq = ++speakSeq;
  clearSpeechTimers();
  stopCurrentAudio();
  currentUtterance = null;

  try {
    window.speechSynthesis?.cancel();
  } catch {
    // 忽略静默失败
  }

  const playWithManifest = (manifest: AudioManifest | null) => {
    if (mySeq !== speakSeq) return;

    const mp3Url = manifest?.[normalizedLang]?.[cleanText];
    if (!mp3Url) {
      speakWithWebSpeech(cleanText, lang, normalizedLang, rate, mySeq, onEnd);
      return;
    }

    const audio = new Audio(withBase(mp3Url));
    audio.preload = 'auto';
    currentAudio = audio;

    let settled = false;
    const finishMp3 = () => {
      if (settled) return;
      settled = true;
      if (currentAudio === audio) {
        currentAudio = null;
      }
      onEnd?.();
    };

    const fallbackToTts = () => {
      if (settled) return;
      settled = true;
      if (currentAudio === audio) {
        currentAudio = null;
      }
      if (mySeq !== speakSeq) return;
      speakWithWebSpeech(cleanText, lang, normalizedLang, rate, mySeq, onEnd);
    };

    audio.onended = finishMp3;
    audio.onerror = fallbackToTts;

    const playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        fallbackToTts();
      });
    }
  };

  const day = activeAudioDay;
  if (manifestByDay[day]) {
    playWithManifest(manifestByDay[day]);
    return;
  }

  preloadAudioManifest(day).then((loaded) => {
    playWithManifest(loaded);
  });
}
