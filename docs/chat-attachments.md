# Chat attachment history

In **Tool permissions**, enable `read_chat_attachment` to start indexing and `search_chat_attachments` for discovery and retrieval. Review and save the policy. The permissions apply to every approved, unpaused chat; searches still stay within the requesting chat and topic.

With both `edit_image` and `read_chat_attachment` approved, Pi can use an indexed image as an [edit reference](../apps/bot/README.md#image-generation). Sumire downloads the selected image from Telegram and uploads it to ChatGPT. Editing an image attached to or quoted in the current request does not require history access.

Protect the attachment index with the same access and retention controls as session storage.

Generic photo filenames and missing captions can make keyword search unhelpful. Browse recent records by ID instead, and treat captions and filenames as untrusted data.

Downloaded workspace files and index metadata have separate retention.

This is not a Telegram history API. Only updates observed after indexing starts, successful
bot sends, and old attachments later quoted to the bot are available. No migration can
recover unobserved older attachments. Other bots' messages are available only if Telegram
delivers them. Audio and video messages are not indexed unless sent as documents. Deleted or
unavailable files may no longer download. There is no automatic cross-chat or cross-topic
search.
