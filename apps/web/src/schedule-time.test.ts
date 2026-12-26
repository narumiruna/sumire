import { afterEach, describe, expect, it, vi } from "vitest"
import { setLocale } from "./i18n.js"
import {
  formatScheduleTime,
  localScheduleTime,
  parseScheduleTime,
  schedulePreview,
} from "./schedule-time.js"

afterEach(() => {
  vi.unstubAllEnvs()
  setLocale("en")
})
describe("schedule dates", () => {
  it("converts the browser-local input to an absolute UTC instant", () => {
    vi.stubEnv("TZ", "Asia/Taipei")
    expect(parseScheduleTime("2026-11-20T09:30")).toBe(Date.parse("2026-11-20T01:30:00Z"))
    expect(localScheduleTime(new Date("2026-11-20T01:30:00Z"))).toBe("2026-11-20T09:30")
  })
  it.each([
    "",
    "2026-02-30T09:30",
    "2026-13-01T09:30",
    "2026-11-20",
    "2026-11-20T25:00",
    "2026-11-20T09:30Z",
    "2026-11-20T09:30:30",
  ])("rejects invalid local input %j", (value) => {
    expect(() => parseScheduleTime(value)).toThrow()
  })
  it("rejects a nonexistent DST clock time instead of silently normalizing", () => {
    vi.stubEnv("TZ", "America/New_York")
    expect(() => parseScheduleTime("2026-03-08T02:30")).toThrow()
    expect(parseScheduleTime("2026-03-08T03:30")).toBe(Date.parse("2026-03-08T07:30:00Z"))
  })
  it("previews the earlier offset for an ambiguous fall-back hour", () => {
    vi.stubEnv("TZ", "America/New_York")
    const time = parseScheduleTime("2026-11-01T01:30")
    expect(time).toBe(Date.parse("2026-11-01T05:30:00Z"))
    expect(formatScheduleTime(time, "America/New_York")).toContain("GMT-4")
  })
  it("shows one run for a one-time task and none for an invalid local time", () => {
    vi.stubEnv("TZ", "America/New_York")
    expect(schedulePreview("2026-03-08T02:30", 60)).toEqual([])
    expect(schedulePreview("", null)).toEqual([])
    expect(schedulePreview("2026-03-08T03:30", null)).toEqual([Date.parse("2026-03-08T07:30:00Z")])
  })
  it.each([
    [1440, "2026-03-08T10:30", "2026-03-09T10:30"],
    [10080, "2026-03-14T10:30", "2026-03-21T10:30"],
  ] as const)(
    "previews %i elapsed minutes across the spring time change",
    (minutes, second, third) => {
      vi.stubEnv("TZ", "America/New_York")
      const times = schedulePreview("2026-03-07T09:30", minutes)
      expect(times.map((time) => localScheduleTime(new Date(time)))).toEqual([
        "2026-03-07T09:30",
        second,
        third,
      ])
    },
  )
  it("distinguishes both occurrences of a repeated hour by their UTC offsets", () => {
    vi.stubEnv("TZ", "America/New_York")
    const times = schedulePreview("2026-11-01T01:30", 60)
    expect(times.map((time) => formatScheduleTime(time, "America/New_York"))).toEqual([
      expect.stringMatching(/01:30.*GMT-4/),
      expect.stringMatching(/01:30.*GMT-5/),
      expect.stringMatching(/02:30.*GMT-5/),
    ])
  })
  it("renders the saved time zone even from a different browser zone", () => {
    vi.stubEnv("TZ", "America/Los_Angeles")
    const time = Date.parse("2026-11-20T01:30:00Z")
    setLocale("zh-TW")
    expect(formatScheduleTime(time, "Asia/Taipei")).toContain("GMT+8")
  })
})
