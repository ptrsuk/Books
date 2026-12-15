-- Walks an OPDS catalogue with KOReader's own catalogue code (fetching,
-- parsing, picking out books, covers, search and file names), with the
-- screen stubbed out.
--
--   ./luajit opds.lua http://server:8080/opds USER PASSWORD
--
-- Run from KOReader's folder (see README.md).
require("setupkoenv")
package.path = "plugins/opds.koplugin/?.lua;" .. package.path
local dummy = setmetatable({}, { __index = function() return function() end end })
for _, name in ipairs{"ui/widget/buttondialog","ui/widget/checkbutton","ui/widget/confirmbox","ui/widget/infomessage",
  "ui/widget/inputdialog","ui/widget/multiinputdialog","ui/network/manager","ui/widget/notification","ui/widget/spinwidget",
  "ui/widget/textviewer","ui/trapper","opdspse"} do package.loaded[name] = dummy end
package.loaded["ui/uimanager"] = { show = function(_, w) io.stderr:write("UI message shown\n") end }
package.loaded["ui/widget/infomessage"] = { new = function(_, o) io.stderr:write("InfoMessage: " .. tostring(o.text) .. "\n"); return o end }
package.loaded["device"] = { model = "Headless", isAndroid = function() return false end, canUseCBZ = function() return false end }
package.loaded["ui/bidi"] = { url = function(u) return u end }
package.loaded["ui/widget/menu"] = { extend = function(_, o) o.__index = o; return o end }
local types = { ["application/epub+zip"] = "epub", ["application/pdf"] = "pdf" }
package.loaded["document/documentregistry"] = {
  hasProvider = function(_, file, mime)
    if mime then return types[mime] ~= nil end
    return file and (file:match("%.epub$") or file:match("%.pdf$")) ~= nil
  end,
  mimeToExt = function(_, mime) return types[mime] end,
}
local OPDSBrowser = require("opdsbrowser")
local browser = setmetatable({ root_catalog_username = arg[2], root_catalog_password = arg[3] }, OPDSBrowser)
local seen, books = {}, {}
local function walk(href, depth)
  if seen[href] or depth > 4 then return end
  seen[href] = true
  local items = browser:genItemTableFromURL(href)
  print(string.rep("  ", depth) .. href .. "  (" .. #items .. " items" .. (browser.search_url and ", search " .. browser.search_url or "") .. ")")
  for _, item in ipairs(items) do
    if item.acquisitions and #item.acquisitions > 0 then
      local a = item.acquisitions[1]
      print(string.rep("  ", depth + 1) .. "BOOK " .. tostring(item.text) .. " | " .. tostring(item.author) .. " | " .. tostring(a.type) .. " | filetype " .. tostring(OPDSBrowser.getFiletype(a)) .. " | cover " .. tostring(item.thumbnail ~= nil))
      books[a.href] = OPDSBrowser.getFiletype(a)
    elseif item.url then
      print(string.rep("  ", depth + 1) .. "LINK " .. tostring(item.text))
      walk(item.url, depth + 1)
    end
  end
end
walk(arg[1], 0)
for href, filetype in pairs(books) do
  print("server file name", browser:getServerFileName(href, filetype))
end
