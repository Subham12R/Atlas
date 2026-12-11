# Atlas desktop UI audit

Reviewed the current renderer on 12 December 2026. The supplied screenshot predates the split header. The current header has one window-control row and one Atlas wordmark in the sidebar.

## Findings in priority order

| Priority | Finding | Proposed change | Acceptance check |
| --- | --- | --- | --- |
| High | At a 900 × 720 window with the sidebar and file panel open, the textarea measured 121 px wide. The voice controls spilled outside the composer and a paragraph wrapped to roughly two words per line. Even at 1280 px the textarea measured just 307 px with both panes open. | Reserve a minimum chat width when sizing the preview. When the panes cannot fit, open the file as an overlay with an explicit return-to-chat action. | At both sizes, every composer control stays inside its surface. Closing the preview restores the same reading position and draft. |
| High | Home stores only the first 22 characters plus an ellipsis for longer first-message titles. A wide header still shows a clipped title, and chats with similar opening phrases become indistinguishable. | Store a meaningful first-line title and truncate only for display. Expose the complete title on hover and keyboard focus. | Two chats beginning with the same phrase remain distinguishable. Renamed titles survive reopening. |
| Medium | The file-panel resize handle is a mouse-driven separator. Keyboard users can open the panel but cannot adjust its width. | Make the separator focusable, expose its current size, and support arrow keys. Keep the visible surface divider-free. | From the keyboard, open, resize and close the preview, then resume typing. |
| Medium | Chat renders the message list on each streamed update and can animate individual words as well as the enclosing message. The source scanner also flagged spring animations. No frame-rate regression was measured. | Profile a long streamed response. If older replies are repeatedly rendered, isolate the active reply and reuse completed message bodies. Honor reduced motion for word reveals. | A long reply can grow while the reader scrolls through earlier messages without jumps. Compare React commit times before and after optimization. |
| Lower | Muted text and small action icons still mix semantic theme tokens with literal grays. The overall palette is coherent, but individual components can drift between light and dark themes. | Standardize secondary text, placeholder and icon colors while touching each surface. Keep glass icons for destinations and files, and plain glyphs for actions. | Inspect the composer, library and settings in both themes with hover, focus and disabled states. |

## Current fixes

Chat scrolling now targets the transcript only. New conversations retain their centered composer. Existing conversations keep the composer at the bottom, and older messages stay in place when the reader scrolls back. Agent tool progress stays inline in the reply, with the floating run-status notification removed.

## Coverage

Verified transcript position with a synthetic 65-message conversation in Chromium at widths of 900 and 1280 px. Inspected the compact split-view screenshot, scanned renderer source, and reviewed the chat, navigation, theme and file-panel components. These findings cover desktop layout and implementation. Screen-reader behavior, frame timing and a full accessibility conformance review remain unmeasured.
