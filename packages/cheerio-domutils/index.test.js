import assert from "node:assert/strict"
import test from "node:test"
import { load } from "cheerio"

test("Cheerio selects, filters and reads elements through the domutils adapter", () => {
  const $ = load("<ul><li>One</li><li class='row'><b>Two</b> &amp; three</li></ul>")
  const rows = $("ul > li")
  assert.equal(rows.filter(".row").text(), "Two & three")
  assert.equal($("li:has(b)").prev().text(), "One")
  assert.equal($("li, .row").length, 2)
})
