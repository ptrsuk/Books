-- Asks KOReader's reading engine about places in a book.
--
--   ./luajit engine.lua BOOK.epub              the place at the top of about forty pages
--   ./luajit engine.lua BOOK.epub PLACE...     how far down the book each place is
--
-- Run from KOReader's folder (see README.md). A place the engine cannot
-- follow comes back as 0, the start of the book.
package.path = "./?.lua;common/?.lua;frontend/?.lua;" .. package.path
package.cpath = "common/?.so;libs/?.so;" .. package.cpath
local cre = require("libs/libkoreader-cre")
cre.initCache((os.getenv("TMPDIR") or "/tmp") .. "/koreader-check-cache", 1024*1024*64, true, 40)
cre.initHyphDict("./data/hyph/")
for f in io.popen("find fonts -name *.ttf"):lines() do pcall(cre.registerFont, f) end
local doc = cre.newDocView(600, 800, 1)
io.stderr:write("dom versions ", tostring(cre.getDomVersionWithNormalizedXPointers()), " ", tostring(cre.getLatestDomVersion()), "\n")
doc:setIntProperty("crengine.render.dpi", 96)
assert(doc:loadDocument(arg[1]))
doc:renderDocument()
local pages = doc:getPages()
print("pages", pages, "height", doc:getFullHeight())
if #arg == 1 then
  for p = 1, pages, math.max(1, math.floor(pages/40)) do
    doc:gotoPage(p)
    print(p, doc:getXPointer(), doc:getCurrentPos())
  end
else
  for i = 2, #arg do
    local ok, y = pcall(doc.getPosFromXPointer, doc, arg[i])
    print(arg[i], ok, y)
  end
end
