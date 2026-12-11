import unittest

import doc_studio


class DocStudioTests(unittest.TestCase):
    def test_extracts_article_from_chatter_and_fences(self):
        text = "Sure!\n```html\n<article><h1>Plan</h1><p>Hi</p></article>\n```\nHope it helps"
        self.assertEqual(doc_studio.finalize(text), "<article><h1>Plan</h1><p>Hi</p></article>")

    def test_wraps_plain_text(self):
        self.assertEqual(doc_studio.finalize("One.\n\nTwo."), "<article><p>One.</p><p>Two.</p></article>")

    def test_sanitizes_active_content(self):
        html = ('<article><h1 onclick="x()">T</h1><script>alert(1)</script>'
                '<a href="javascript:alert(1)">l</a><img src="https://evil.test/p.png">'
                '<iframe src="x"></iframe><style>@import url(https://x/y.css); p{color:red}</style></article>')
        out = doc_studio.finalize(html)
        for bad in ("onclick", "<script", "javascript:", "evil.test", "<iframe", "@import"):
            self.assertNotIn(bad, out)
        self.assertIn("p{color:red}", out)

    def test_edit_prompt_carries_document(self):
        prompt = doc_studio.compose_prompt("make it shorter", "<article><h1>A</h1></article>")
        self.assertIn("<h1>A</h1>", prompt)
        self.assertIn("make it shorter", prompt)
        self.assertNotIn("<h1>A</h1>", doc_studio.compose_prompt("write a memo"))

    def test_title(self):
        self.assertEqual(doc_studio.title_of("<article><h1>Q4 <em>plan</em></h1></article>"), "Q4 plan")
        self.assertEqual(doc_studio.title_of("<article><h2>Fallback heading</h2></article>"), "Fallback heading")
        self.assertEqual(doc_studio.title_of("<article></article>"), "Untitled document")

    def test_converts_markdown_fallback_with_headings_tables_and_lists_to_html(self):
        md = (
            "# Artifact Guide\n\n"
            "## 1. Slots\n\n"
            "| Slot | Stat |\n"
            "| --- | --- |\n"
            "| Flower | **HP** |\n\n"
            "- Prioritize `CRIT`\n"
            "- Save resin"
        )
        out = doc_studio.finalize(md)
        self.assertEqual(doc_studio.title_of(out), "Artifact Guide")
        self.assertIn("<h1>Artifact Guide</h1>", out)
        self.assertIn("<h2>1. Slots</h2>", out)
        self.assertIn("<table><thead><tr><th>Slot</th><th>Stat</th></tr></thead>"
                      "<tbody><tr><td>Flower</td><td><strong>HP</strong></td></tr></tbody></table>", out)
        self.assertIn("<ul><li>Prioritize <code>CRIT</code></li><li>Save resin</li></ul>", out)


class StudioScopedEditAndDiagramTests(unittest.TestCase):
    def test_scoped_prompt_names_the_passage(self):
        prompt = doc_studio.compose_prompt("make it formal", "<article><p>hey there</p></article>", selection="hey there")
        self.assertIn("hey there", prompt)
        self.assertIn("that passage only", prompt)

    def test_unscoped_edit_unchanged(self):
        prompt = doc_studio.compose_prompt("shorter", "<article><p>x</p></article>")
        self.assertNotIn("selected this passage", prompt)

    def test_asset_placeholders_survive_sanitizer(self):
        html = '<article><figure><img src="atlas-asset:2" alt="d"></figure></article>'
        self.assertIn('src="atlas-asset:2"', doc_studio.finalize(html))

    def test_data_urls_are_still_stripped(self):
        self.assertNotIn("data:", doc_studio.finalize('<article><img src="data:image/png;base64,AAAA"></article>'))

    def test_extract_mermaid_from_fence_and_chatter(self):
        reply = "Sure! Here it is:\n```mermaid\nflowchart TD\n  A[Start] --> B[End]\n  click A call evil()\n```\nEnjoy"
        code = doc_studio.extract_mermaid(reply)
        self.assertTrue(code.startswith("flowchart TD"))
        self.assertIn("A[Start] --> B[End]", code)
        self.assertNotIn("click", code)

    def test_extract_mermaid_rejects_non_diagram(self):
        with self.assertRaises(ValueError):
            doc_studio.extract_mermaid("I cannot draw that.")


if __name__ == "__main__":
    unittest.main()
