// cheerio-select 2 and css-select 5 still expect isTag on the domutils adapter.
export { isTag } from "domhandler"
export {
  existsOne,
  find,
  findAll,
  findOne,
  getAttributeValue,
  getChildren,
  getFeed,
  getName,
  getParent,
  getSiblings,
  getText,
  hasAttrib,
  innerText,
  nextElementSibling,
  prevElementSibling,
  removeElement,
  removeSubsets,
  textContent,
  uniqueSort,
} from "domutils-upstream"
