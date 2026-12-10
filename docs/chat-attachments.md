# Chat attachment history

Enable `read_chat_attachment` in a chat's tool policy to start indexing. Enable `search_chat_attachments` too for discovery and retrieval.

Protect the attachment index with the same access and retention controls as session storage.

Generic photo filenames and missing captions can make keyword search unhelpful. Browse recent records by ID instead, and treat captions and filenames as untrusted data.

Downloaded workspace files and index metadata have separate retention.

This is not a Telegram history API. Only updates observed after indexing starts, successful
bot sends, and old attachments later quoted to the bot are available. No migration can
recover unobserved older attachments. Other bots' messages are available only if Telegram
delivers them. Audio and video messages are not indexed unless sent as documents. Deleted or
unavailable files may no longer download. There is no automatic cross-chat or cross-topic
search.
