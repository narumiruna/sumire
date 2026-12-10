# Chat attachment history

Administrators can enable `search_chat_attachments` and `read_chat_attachment` in a chat's tool policy. Both tools are disabled by default. Enable `read_chat_attachment` to start indexing; enable both for discovery and retrieval. Existing image/document input switches and byte limits still apply.

The bot indexes photos and documents it receives, including passive group messages and quoted messages, and successful photo/document/media-group sends made through its Telegram API. It stores at most 1,000 attachment metadata records per chat in a private SQLite file under `<session-root>/<chat-id>/attachments-index/`. Original bytes are downloaded only on explicit tool retrieval. The database contains Telegram file identifiers and should be protected with the same controls and retention policy as session storage.

`search_chat_attachments` searches filenames, captions, and sender usernames within the current chat and exact topic. It returns at most 20 results; use `before_message_id` to page backward. Empty query lists recent attachments. Generic photo filenames and missing captions can make keyword search unhelpful; browse recent records by ID instead. Captions and filenames are untrusted data.

`read_chat_attachment` takes only `message_id`. It gets the chat and topic from the current
live, attributable Telegram request, never from model arguments. Scheduled, article-only,
or ambiguous merged requests without an attributable live scope cannot access these tools.
The bot checks scope again after download and file staging. Revoking tool access blocks
further results.

The tool enforces configured byte limits while streaming downloads, not just by checking
Telegram metadata. It returns an image directly when applicable. When the coding sandbox is
available, it saves the original photo or document under `/workspace/telegram-attachments/`
with a generated filename. Other tools can read or process that path later. The attachment
tool never executes or publishes the file. Downloaded workspace files and index metadata
have separate retention.

This is not a Telegram history API. Only updates observed after indexing starts, successful
bot sends, and old attachments later quoted to the bot are available. No migration can
recover unobserved older attachments. Other bots' messages are available only if Telegram
delivers them. Audio and video messages are not indexed unless sent as documents. Deleted or
unavailable files may no longer download. There is no automatic cross-chat or cross-topic
search.
