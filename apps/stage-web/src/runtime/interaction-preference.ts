export type InteractionPreference = 'quiet' | 'normal' | 'invited'

const COMMANDS: Record<InteractionPreference, readonly string[]> = {
  quiet: ['/quiet', '安静模式', '暂时别主动打扰我', '先别主动打扰我', '别主动打扰我', '暂时不要主动打扰我', '请不要主动打扰我', '暂时别主动说话', '先别主动说话', '不要主动说话'],
  normal: ['/normal', '恢复正常模式', '恢复正常交流', '恢复正常'],
  invited: ['/invited', '可以主动交流了', '可以主动说话了', '可以主动打扰我了', '允许主动交流'],
}

export const PREFERENCE_ACKNOWLEDGEMENTS: Record<InteractionPreference, string> = {
  quiet: '我先不主动说话，你找我时我照常回答。',
  normal: '恢复正常交流。',
  invited: '可以主动交流了，我会挑合适的时候开口。',
}

// Whole-message commands avoid treating quotations, questions or negations as permission.
export function recognizeInteractionPreference(text: string): InteractionPreference | undefined {
  const command = text.normalize('NFKC').trim().toLowerCase().replace(/[。.!！]+$/u, '').trim()
  return (Object.keys(COMMANDS) as InteractionPreference[]).find(preference => COMMANDS[preference].includes(command))
}

export type EnvironmentGoal = 'foreground' | 'current-page' | 'media' | 'recent-activity'

// Whole requests only. A match authorizes resolving one target, never another
// clause, quoted request, question about the feature, or keyword in free text.
const ENVIRONMENT_REQUESTS: Record<EnvironmentGoal, RegExp> = {
  foreground: /^(?:(?:请|帮我|你)?(?:看一下|看看|看一看)我?(?:现在|当前)?的?(?:桌面|屏幕|前台窗口)(?:上?(?:在(?:干|做)什么|显示了?什么))?|(?:请|帮我|你)?(?:看一下|看看)我现在在(?:干|做)什么|what am i doing on my (?:desktop|screen)|(?:please )?(?:take a look at|look at|check) my (?:current )?(?:desktop|screen|foreground window))$/iu,
  'current-page': /^(?:(?:请|帮我|你)?(?:看一下|看看|看一看|解释一下|总结一下)(?:当前|这个|我现在打开的|我正在看的)(?:网页|页面)(?:(?:\s*,\s*)?(?:告诉我|说说)?它?(?:主要)?在(?:讲|说)什么)?|what is (?:this|the current) (?:webpage|web page|page) about|(?:please )?(?:explain|summarize|take a look at) (?:this|the current) (?:webpage|web page))$/iu,
  media: /^(?:(?:(?:请|你|帮我)?(?:听听|听一下|听一听|看看|看一下))?(?:(?:我(?:现在|当前)|(?:现在|当前)我?)(?:的)?(?:桌面|电脑|播放器)?上?)?(?:正在|在)?(?:播放|播|放)(?:的?是?)什么(?:音乐|歌曲|歌)|这首歌叫什么(?:名字)?|当前播放器在放什么|what (?:song|music|track) is (?:currently )?playing(?: right now)?|what is this song(?: called)?)$/iu,
  'recent-activity': /^(?:(?:我)?刚才都?在(?:干|做)什么|(?:我)?最近在电脑上做了(?:哪些事|什么)|what (?:was i just doing|did i (?:just )?do) on my (?:desktop|computer|screen))$/iu,
}

function normalizeRequest(text: string): string {
  return text.normalize('NFKC').trim().replace(/[。.!?]+$/u, '').trim()
}

export function recognizeEnvironmentGoal(text: string, previousUserText?: string, recentMedia = false, mediaAnswered = false): EnvironmentGoal | undefined {
  const request = normalizeRequest(text)
  const goal = (Object.keys(ENVIRONMENT_REQUESTS) as EnvironmentGoal[]).find(candidate => ENVIRONMENT_REQUESTS[candidate].test(request))
  if (goal) return goal
  // A time cue rechecks the task. A demonstrative needs a resolved referent from the reply.
  if (recentMedia && /^(?:(?:那\s*)?(?:现在|当前)\s*呢?|(?:and\s+)?now)$/iu.test(request)) return 'media'
  if (recentMedia && mediaAnswered && /^(?:那\s*)?[这那]个\s*呢$/u.test(request)) return 'media'
  if ((recentMedia || (previousUserText && ENVIRONMENT_REQUESTS.media.test(normalizeRequest(previousUserText))))
    && /^(?:(?:不对|不是),?\s*)?(?:你|请)?再听(?:听|一下|一遍)$/u.test(request)) return 'media'
}
