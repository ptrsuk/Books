-- Drives KOReader's own sync client and reading engine against an Earmark server.
--
--   ./luajit sync.lua BOOK.epub http://server:8080/kosync push PAGE
--   ./luajit sync.lua BOOK.epub http://server:8080/kosync pull
--
-- Run from KOReader's folder (see README.md). The account comes from
-- BOOKS_USER and BOOKS_PASSWORD. "push" opens the book at PAGE and sends
-- that place as a KOReader device would; "pull" asks the server for the
-- place and shows the page KOReader's engine lands on.
require("setupkoenv")
package.path = "plugins/kosync.koplugin/?.lua;" .. package.path
package.loaded["ui/uimanager"] = {}; package.loaded["device"] = { model = "Headless" }
local util = {}
do -- KOReader's own partialMD5, lifted from frontend/util.lua without the rest of that file
  local src = io.open("frontend/util.lua"):read("*a")
  local body = src:match("(function util%.partialMD5.-\nend)\n")
  local chunk = assert(loadstring("local util, md5, lshift = ...\n" .. body))
  chunk(util, require("ffi/sha2").md5, require("bit").lshift)
end
local md5 = require("ffi/sha2").md5
local book, server, mode = arg[1], arg[2], arg[3]
local client = require("KOSyncClient"):new{
  custom_url = server,
  service_spec = "plugins/kosync.koplugin/api.json",
}
local user = assert(os.getenv("BOOKS_USER"), "set BOOKS_USER")
local key = md5(assert(os.getenv("BOOKS_PASSWORD"), "set BOOKS_PASSWORD"))
local digest = util.partialMD5(book)
print("digest", digest)
print("authorize", client:authorize(user, key))
print("a wrong key is refused", not client:authorize(user, md5("not the password")))
local cre = require("libs/libkoreader-cre")
cre.initCache((os.getenv("TMPDIR") or "/tmp") .. "/koreader-check-cache", 1024*1024*64, true, 40)
cre.initHyphDict("./data/hyph/")
for f in io.popen("find fonts -name *.ttf"):lines() do pcall(cre.registerFont, f) end
local doc = cre.newDocView(600, 800, 1)
assert(doc:loadDocument(book)); doc:renderDocument()
local pages = doc:getPages()
if mode == "push" then
  local page = tonumber(arg[4])
  doc:gotoPage(page)
  local xp = doc:getXPointer()
  print("at page", page, "of", pages, xp)
  client:update_progress(user, key, digest, xp, page / pages, "Headless KOReader", "TESTDEVICE01",
    function(ok, body) print("update", ok, body and body.document, body and body.timestamp) end)
else
  client:get_progress(user, key, digest, function(ok, body)
    print("get", ok, body and body.progress, body and body.percentage, body and body.device)
    if body and body.progress then
      doc:gotoXPointer(body.progress)
      print("lands on page", doc:getCurrentPage(), "of", pages, "=", doc:getCurrentPage() / pages)
    end
  end)
end
