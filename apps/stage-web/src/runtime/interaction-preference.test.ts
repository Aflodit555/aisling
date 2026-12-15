import { describe, expect, it } from 'vitest'
import { recognizeEnvironmentGoal, recognizeInteractionPreference } from './interaction-preference'

describe('explicit interaction preference commands', () => {
  it.each([
    ['暂时别主动打扰我', 'quiet'],
    [' 请不要主动打扰我。 ', 'quiet'],
    ['/QUIET!', 'quiet'],
    ['恢复正常交流', 'normal'],
    ['/normal', 'normal'],
    ['可以主动交流了！', 'invited'],
    ['/invited', 'invited'],
  ] as const)('recognizes the complete command %s', (text, expected) => {
    expect(recognizeInteractionPreference(text)).toBe(expected)
  })

  it.each([
    '你好', '谢谢', '安静', '不要进入安静模式', '我不是说暂时别主动打扰我',
    '请解释“暂时别主动打扰我”是什么意思', '翻译：暂时别主动打扰我',
    '他说：暂时别主动打扰我', '暂时别主动打扰我，但是帮我解释一下这段代码',
    '可以主动交流了吗？', '恢复正常交流吗？', '',
  ])('does not infer intent from keywords or quoted/ambiguous text: %s', (text) => {
    expect(recognizeInteractionPreference(text)).toBeUndefined()
  })
})

it.each([
  ['我刚才都在做什么？', 'recent-activity'],
  ['最近在电脑上做了什么？', 'recent-activity'],
])('recognizes recent-activity requests %s', (text, goal) => {
  expect(recognizeEnvironmentGoal(text)).toBe(goal)
})

it.each([
  '看一下我现在的桌面。', '看看我现在在干什么？', '你看看我当前的屏幕。',
  'What am I doing on my desktop?', 'Take a look at my screen.',
  '看一下当前网页。', '帮我看看这个页面在讲什么。', 'What is this webpage about?',
  '你听听现在我桌面在放的是什么音乐', '现在播放的是什么音乐？', 'What song is playing?',
  '我喜欢这首歌', '不要看一下我现在的桌面', '“看一下我现在的桌面。”', '`what song is playing?`',
  '不对，你再听一下', '你记得我上一首放的歌是什么吗？', '你听听我明天要放的音乐',
])('routes live desktop/webpage/media and ordinary expressions to LLM tool calling instead of regex bypass: %s', text => {
  expect(recognizeEnvironmentGoal(text)).toBeUndefined()
})
