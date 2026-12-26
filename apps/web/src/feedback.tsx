import { type Feedback, type Issue, MAX_SCREENSHOT_BYTES } from "@narumitw/sumire-issues"
import {
  CameraIcon,
  ChatBubbleIcon,
  CropIcon,
  Pencil1Icon,
  UploadIcon,
} from "@radix-ui/react-icons"
import { Button, Callout, Dialog, Flex, IconButton, Text, TextArea } from "@radix-ui/themes"
import { type PointerEvent, useEffect, useRef, useState } from "react"
import { ApiError, request } from "./api.js"
import {
  captureViewport,
  drawFeedback,
  encodeFeedback,
  imagePoint,
  loadScreenshot,
  type Mark,
  type Point,
  type Rectangle,
  rectangle,
} from "./feedback-image.js"
import { errorMessage, LocalizedError, type MessageKey, t } from "./i18n.js"
import { type Page, pageLabel } from "./navigation.js"

const tools = ["pen", "box", "redact", "crop"] as const
type Tool = (typeof tools)[number]
export function FeedbackWidget({
  csrf,
  section,
  onCreated,
  onExpired,
}: {
  csrf: string
  section: Page
  onCreated(issue: Issue): void
  onExpired(): void
}) {
  const [expanded, setExpanded] = useState(false)
  const [open, setOpen] = useState(false)
  const [source, setSource] = useState<HTMLCanvasElement>()
  const [metadata, setMetadata] = useState<ReturnType<typeof context>>()
  const [description, setDescription] = useState("")
  const [analyzeAfterSubmit, setAnalyzeAfterSubmit] = useState(false)
  const [marks, setMarks] = useState<Mark[]>([])
  const [tool, setTool] = useState<Tool>("pen")
  const [crop, setCrop] = useState<Rectangle>()
  const [selection, setSelection] = useState<Rectangle>()
  const [review, setReview] = useState<string>()
  const [error, setError] = useState<Error>()
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const start = useRef<Point | undefined>(undefined)
  const activePointer = useRef<number | undefined>(undefined)
  const submission = useRef<AbortController | undefined>(undefined)
  const viewportVersion = useRef(0)
  const gesture = useRef<Mark | undefined>(undefined)
  const submitted = useRef<Feedback | undefined>(undefined)
  const live = useRef(true)
  const pageVersion = useRef(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: Page changes invalidate in-flight local captures.
  useEffect(() => {
    pageVersion.current++
  }, [section])
  const controller = useRef(new AbortController())
  useEffect(() => {
    const resized = () => {
      viewportVersion.current++
    }
    window.addEventListener("resize", resized)
    return () => window.removeEventListener("resize", resized)
  }, [])
  const blockedCapture = ["Secrets & variables", "Durable"].includes(section)
  useEffect(
    () => () => {
      live.current = false
      controller.current.abort()
    },
    [],
  )
  useEffect(() => {
    if (!open || review || !source || !canvas.current) return
    try {
      drawFeedback(canvas.current, source, marks, undefined, selection ?? crop)
    } catch {
      setError(new LocalizedError("feedback.editorFailed"))
    }
  }, [source, marks, crop, selection, open, review])
  useEffect(() => {
    if (!open || (!source && !description)) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [open, source, description])
  function reset() {
    setOpen(false)
    setExpanded(false)
    setSource(undefined)
    setDescription("")
    setAnalyzeAfterSubmit(false)
    setMarks([])
    setCrop(undefined)
    setSelection(undefined)
    setReview(undefined)
    setError(undefined)
    setUncertain(false)
    submitted.current = undefined
    start.current = undefined
    gesture.current = undefined
    activePointer.current = undefined
  }
  function close() {
    if (busy) return
    if (
      (source || description) &&
      !window.confirm(t(uncertain ? "feedback.discardUncertain" : "feedback.discard"))
    )
      return
    reset()
  }
  function context() {
    return {
      section,
      viewport: {
        width: Math.min(10000, window.innerWidth),
        height: Math.min(10000, window.innerHeight),
      },
    }
  }
  async function prepare(
    capture: (viewport: Feedback["source"]["viewport"]) => Promise<HTMLCanvasElement>,
    fallback: MessageKey = "feedback.captureFailed",
  ) {
    setBusy(true)
    setError(undefined)
    const origin = context()
    const version = pageVersion.current
    const viewport = viewportVersion.current
    try {
      const image = await capture(origin.viewport)
      if (
        viewport !== viewportVersion.current ||
        origin.viewport.width !== window.innerWidth ||
        origin.viewport.height !== window.innerHeight
      )
        throw new LocalizedError("feedback.viewportChanged")
      if (version !== pageVersion.current) throw new LocalizedError("feedback.pageChanged")
      if (live.current) {
        setSource(image)
        setMetadata(origin)
        setOpen(true)
        setExpanded(false)
      }
    } catch (error) {
      if (live.current)
        setError(error instanceof LocalizedError ? error : new LocalizedError(fallback))
    } finally {
      if (live.current) setBusy(false)
    }
  }
  function point(event: PointerEvent<HTMLCanvasElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    return imagePoint(
      { x: event.clientX, y: event.clientY },
      { x: bounds.left, y: bounds.top, width: bounds.width, height: bounds.height },
      event.currentTarget.width,
      event.currentTarget.height,
    )
  }
  function down(event: PointerEvent<HTMLCanvasElement>) {
    if (
      busy ||
      activePointer.current !== undefined ||
      uncertain ||
      !source ||
      (tool !== "crop" && marks.length >= 100) ||
      (event.pointerType === "mouse" && event.button !== 0)
    )
      return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    activePointer.current = event.pointerId
    const position = point(event)
    start.current = position
    gesture.current =
      tool === "pen"
        ? { kind: "pen", points: [position] }
        : tool === "crop"
          ? undefined
          : { kind: tool, from: position, to: position }
    const initial = gesture.current
    if (initial) setMarks((current) => [...current, initial])
  }
  function move(event: PointerEvent<HTMLCanvasElement>) {
    if (!start.current || activePointer.current !== event.pointerId) return
    const position = point(event)
    if (tool === "crop") setSelection(rectangle(start.current, position))
    else if (gesture.current) {
      const mark = gesture.current
      gesture.current =
        mark.kind === "pen"
          ? { ...mark, points: [...mark.points.slice(-4999), position] }
          : { ...mark, to: position }
      const next = gesture.current
      setMarks((current) => [...current.slice(0, -1), next])
    }
  }
  function up(event: PointerEvent<HTMLCanvasElement>) {
    if (!start.current || activePointer.current !== event.pointerId) return
    move(event)
    if (tool === "crop") {
      const area = rectangle(start.current, point(event))
      if (area.width >= 2 && area.height >= 2) setCrop(area)
      setSelection(undefined)
    }
    start.current = undefined
    gesture.current = undefined
    activePointer.current = undefined
  }
  async function submit() {
    if (submission.current) return
    const attempt = new AbortController()
    submission.current = attempt
    const deadline = setTimeout(() => attempt.abort(), 30000)
    const previouslyUncertain = uncertain
    setBusy(true)
    setError(undefined)
    try {
      const value = submitted.current ?? {
        requestId: crypto.randomUUID(),
        description,
        source: metadata ?? context(),
        ...(review ? { screenshot: review } : {}),
        ...(analyzeAfterSubmit ? { analyze: true } : {}),
      }
      submitted.current = value
      const issue = await request<Issue>(
        "issues",
        csrf,
        value,
        "POST",
        AbortSignal.any([controller.current.signal, attempt.signal]),
      )
      if (live.current) {
        reset()
        onCreated(issue)
      }
    } catch (error) {
      if (!live.current) return
      if (error instanceof ApiError && error.status === 401) {
        reset()
        onExpired()
        return
      }
      const unknownOutcome =
        previouslyUncertain || !(error instanceof ApiError) || error.status >= 500
      setUncertain(unknownOutcome)
      if (unknownOutcome) setError(new LocalizedError("feedback.uncertain"))
      else {
        submitted.current = undefined
        setError(error)
      }
    } finally {
      clearTimeout(deadline)
      if (submission.current === attempt) submission.current = undefined
      if (live.current) setBusy(false)
    }
  }
  return (
    <>
      <div className="feedback-launcher" data-feedback-ui>
        {expanded && (
          <fieldset className="feedback-toolbar" aria-label={t("feedback.toolbar")}>
            <Button
              disabled={busy || blockedCapture}
              title={t(blockedCapture ? "feedback.sensitiveHelp" : "feedback.captureHelp")}
              onClick={() => void prepare(captureViewport)}
            >
              <CameraIcon aria-hidden />
              {t("feedback.capture")}
            </Button>
            <Button disabled={busy} onClick={() => file.current?.click()}>
              <UploadIcon aria-hidden />
              {t("feedback.upload")}
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                setMetadata(context())
                setOpen(true)
                setExpanded(false)
              }}
            >
              <Pencil1Icon aria-hidden />
              {t("feedback.text")}
            </Button>
            {blockedCapture && <Text size="2">{t("feedback.sensitive")}</Text>}
          </fieldset>
        )}
        {busy && !open && (
          <Text size="2" role="status">
            {t("feedback.processing")}
          </Text>
        )}
        {!open && error && (
          <Callout.Root color="red" role="alert">
            <Callout.Text>{errorMessage(error)}</Callout.Text>
          </Callout.Root>
        )}
        <IconButton
          size="3"
          radius="full"
          aria-label={t("feedback.title")}
          aria-expanded={expanded}
          disabled={busy || open}
          onClick={() => setExpanded(!expanded)}
        >
          <ChatBubbleIcon aria-hidden />
        </IconButton>
        <input
          ref={file}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          hidden
          onChange={(event) => {
            const value = event.target.files?.[0]
            event.target.value = ""
            if (value) void prepare(() => loadScreenshot(value), "feedback.uploadFailed")
          }}
        />
      </div>
      <Dialog.Root
        open={open}
        onOpenChange={(next) => {
          if (!next) close()
        }}
      >
        <Dialog.Content maxWidth="1000px" data-feedback-ui className="feedback-dialog">
          <Dialog.Title>{t("feedback.title")}</Dialog.Title>
          <Dialog.Description>
            {t(source ? "feedback.imageHelp" : "feedback.textHelp")}
          </Dialog.Description>
          <Text as="p" size="2">
            {t("feedback.privacy", { section: pageLabel(metadata?.section ?? section) })}
          </Text>
          {source && !review && (
            <>
              <Flex gap="2" wrap="wrap" role="group" aria-label={t("feedback.annotationTools")}>
                {tools.map((value) => (
                  <Button
                    key={value}
                    variant={tool === value ? "solid" : "soft"}
                    aria-pressed={tool === value}
                    disabled={busy || uncertain}
                    onClick={() => setTool(value)}
                  >
                    {value === "crop" && <CropIcon aria-hidden />}
                    {t(`feedback.tool.${value}`)}
                  </Button>
                ))}
                <Button
                  disabled={busy || uncertain || !marks.length}
                  onClick={() => setMarks((current) => current.slice(0, -1))}
                >
                  {t("feedback.undo")}
                </Button>
                <Button disabled={busy || uncertain || !crop} onClick={() => setCrop(undefined)}>
                  {t("feedback.clearCrop")}
                </Button>
              </Flex>
              <Text as="p" size="2">
                {t("feedback.annotationHelp")}
              </Text>
              <canvas
                ref={canvas}
                className="feedback-canvas"
                aria-label={t("feedback.canvas")}
                onPointerDown={down}
                onPointerMove={move}
                onPointerUp={up}
                onPointerCancel={(event) => {
                  if (activePointer.current !== event.pointerId) return
                  activePointer.current = undefined
                  start.current = undefined
                  gesture.current = undefined
                  setSelection(undefined)
                }}
              />
              <Button
                disabled={busy || uncertain}
                onClick={() => {
                  try {
                    const encoded = encodeFeedback(source, marks, crop)
                    activePointer.current = undefined
                    start.current = undefined
                    gesture.current = undefined
                    setSelection(undefined)
                    setReview(encoded)
                    setError(undefined)
                  } catch (error) {
                    setError(
                      error instanceof LocalizedError
                        ? error
                        : new LocalizedError("feedback.processFailed"),
                    )
                  }
                }}
              >
                {t("feedback.preview")}
              </Button>
            </>
          )}
          {review && (
            <>
              <img
                className="feedback-preview"
                src={`data:image/png;base64,${review}`}
                alt={t("feedback.previewAlt")}
              />
              <Button disabled={busy || uncertain} onClick={() => setReview(undefined)}>
                {t("feedback.editImage")}
              </Button>
            </>
          )}
          <label className="feedback-description" htmlFor="feedback-description">
            {t(source ? "feedback.optionalDescription" : "feedback.description")}
            <TextArea
              id="feedback-description"
              value={description}
              maxLength={8000}
              disabled={busy || uncertain}
              onChange={(event) => setDescription(event.target.value)}
              placeholder={t("feedback.placeholder")}
            />
          </label>
          <label htmlFor="feedback-analyze">
            <input
              id="feedback-analyze"
              type="checkbox"
              checked={analyzeAfterSubmit}
              disabled={busy || uncertain}
              onChange={(event) => setAnalyzeAfterSubmit(event.target.checked)}
            />{" "}
            {t("issues.analyzeConsent")}
          </label>
          <Text as="p" size="2">
            {t("feedback.attachmentLimit", { max: MAX_SCREENSHOT_BYTES / 1024 / 1024 })}{" "}
            {t("issues.feedbackHelp")}
          </Text>
          {error && (
            <Callout.Root color="red" role="alert">
              <Callout.Text>{errorMessage(error)}</Callout.Text>
            </Callout.Root>
          )}
          <Flex justify="end" gap="3" mt="4" wrap="wrap">
            {busy && (
              <Button variant="soft" onClick={() => submission.current?.abort()}>
                {t("issues.stopWaiting")}
              </Button>
            )}
            <Button variant="soft" disabled={busy} onClick={close}>
              {t("app.cancel")}
            </Button>
            <Button
              disabled={busy || Boolean(source && !review) || (!review && !description.trim())}
              onClick={() => void submit()}
            >
              {t(busy ? "feedback.sending" : uncertain ? "feedback.retry" : "feedback.submit")}
            </Button>
          </Flex>
        </Dialog.Content>
      </Dialog.Root>
    </>
  )
}
