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
  ['看一下我现在的桌面。', 'foreground'], ['看看我现在在干什么？', 'foreground'], ['你看看我当前的屏幕。', 'foreground'],
  ['What am I doing on my desktop?', 'foreground'], ['Take a look at my screen.', 'foreground'],
  ['看一下当前网页。', 'current-page'], ['帮我看看这个页面在讲什么。', 'current-page'], ['解释一下我现在打开的网页。', 'current-page'],
  ['What is this webpage about?', 'current-page'],
  ['看一下我现在的桌面在干什么。', 'foreground'],
  ['看一下我现在打开的网页，告诉我它主要在讲什么。', 'current-page'],
  ['你听听现在我桌面在放的是什么音乐', 'media'],
  ['现在播放的是什么音乐？', 'media'], ['这首歌叫什么？', 'media'], ['当前播放器在放什么？', 'media'],
  ['What song is playing?', 'media'],
  ['我刚才都在做什么？', 'recent-activity'], ['最近在电脑上做了什么？', 'recent-activity'],
])('recognizes the explicit environment request %s', (text, goal) => {
  expect(recognizeEnvironmentGoal(text)).toBe(goal)
})

it.each([
  '我喜欢这首歌', '不要看一下我现在的桌面', '“看一下我现在的桌面。”', '`what song is playing?`',
  '请解释「看一下我现在的桌面」这句话', 'This page looks interesting.', 'screen?', '你能看见吗？',
  '看一下我现在的桌面，并告诉我现在播放的是什么音乐', 'Look at my screen and explain what song is playing.',
  'What song is playing in the film?', 'If I say: look at my screen, what happens?', '帮我搜索关于网页的教程',
  '不对，你再听一下', '你记得我上一首放的歌是什么吗？', '你听听我明天要放的音乐',
])('leaves an ambiguous or quoted environment expression on ordinary Chat %s', text => {
  expect(recognizeEnvironmentGoal(text)).toBeUndefined()
})

it('rechecks current media only when the immediately preceding question names current playback', () => {
  expect(recognizeEnvironmentGoal('不对，你再听一下', '你听听现在我桌面在放的是什么音乐')).toBe('media')
  expect(recognizeEnvironmentGoal('不对，你再听一下', '听说你喜欢音乐')).toBeUndefined()
  expect(recognizeEnvironmentGoal('他说“不对，你再听一下”', 'What song is playing?')).toBeUndefined()
})
