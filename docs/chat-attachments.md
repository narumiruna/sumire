# Chat attachment history

Administrators can enable `search_chat_attachments` and `read_chat_attachment` in a chat's tool policy. Both tools are disabled by default. Enable `read_chat_attachment` to start indexing; enable both for discovery and retrieval. Existing image/document input switches and byte limits still apply.

The bot indexes photos and documents it receives, including passive group messages and quoted messages, and successful photo/document/media-group sends made through its Telegram API. It stores at most 1,000 attachment metadata records per chat in a private SQLite file under `<session-root>/<chat-id>/attachments-index/`. Original bytes are downloaded only on explicit tool retrieval. The database contains Telegram file identifiers and should be protected with the same controls and retention policy as session storage.

`search_chat_attachments` searches filenames, captions, and sender usernames within the current chat and exact topic. It returns at most 20 results; use `before_message_id` to page backward. Empty query lists recent attachments. Generic photo filenames and missing captions can make keyword search unhelpful; browse recent records by ID instead. Captions and filenames are untrusted data.

`read_chat_attachment` takes only `message_id`; the chat/topic come from the current live, attributable Telegram request, never model arguments. It returns an image directly when applicable, and saves the original photo/document to a generated filename under `/workspace/telegram-attachments/` when the coding sandbox is available. It never executes or publishes the file. Tools can read or process the saved path later. Retention of downloaded workspace files is separate from metadata retention.

Limits: this is not a Telegram history API. Only updates observed after indexing is enabled, successful bot sends, or old attachments subsequently quoted to the bot are available. Deleted/unavailable files may no longer download. Other bots' messages are available only if Telegram delivers them. Audio/video messages are not indexed unless sent as documents. Scheduled, article-only, or ambiguous merged requests without an attributable live scope cannot access these tools. Scope checks are repeated after download and file staging, and tool-policy revocation blocks further results. Downloads enforce configured limits while streaming, not only Telegram metadata.

No migration can recover unobserved older attachments, and no automatic cross-chat or cross-topic search is provided.
