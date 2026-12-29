// Made by web/scripts/make-inpage.mjs from web/src/reader/inpage.ts. Do not edit.
// Sources: d4f899172dbf3bb9
(function() {

// web/src/reader/epub/sentence.ts
	const SKIP = /* @__PURE__ */ new Set([
		"script",
		"style",
		"head",
		"title",
		"rt",
		"rp"
	]);
	const BLOCK = /* @__PURE__ */ new Set([
		"p",
		"div",
		"br",
		"li",
		"h1",
		"h2",
		"h3",
		"h4",
		"h5",
		"h6",
		"tr",
		"blockquote",
		"section",
		"article",
		"td",
		"th",
		"dt",
		"dd",
		"figcaption"
	]);
	function lettersOf(root) {
		const letters = {
			nodes: [],
			node: [],
			at: [],
			parted: /* @__PURE__ */ new Set()
		};
		let gap = false;
		let block = false;
		const visit = (parent) => {
			for (let child = parent.firstChild; child; child = child.nextSibling) if (child.nodeType === 3 || child.nodeType === 4) {
				const text = child.data;
				const index = letters.nodes.push(child) - 1;
				for (let at = 0; at < text.length; at += 1) {
					const code = text.charCodeAt(at);
					if (code === 32 || code >= 9 && code <= 13) {
						gap = true;
						continue;
					}
					if (gap && letters.node.length > 0) {
						if (block) letters.parted.add(letters.node.length);
						letters.node.push(letters.node[letters.node.length - 1]);
						letters.at.push(letters.at[letters.at.length - 1]);
					}
					gap = block = false;
					letters.node.push(index);
					letters.at.push(at);
				}
			} else if (child.nodeType === 1) {
				const name = child.localName.toLowerCase();
				if (SKIP.has(name)) continue;
				if (BLOCK.has(name)) gap = block = true;
				visit(child);
				if (BLOCK.has(name)) gap = block = true;
			}
		};
		visit(root);
		return letters;
	}
	const known = /* @__PURE__ */ new WeakMap();
	function lettersIn(doc) {
		let letters = known.get(doc);
		if (!letters || !letters.nodes.every((node) => node.isConnected)) {
			letters = lettersOf(doc.body ?? doc.documentElement);
			known.set(doc, letters);
		}
		return letters;
	}
	function textLength(root) {
		return lettersOf(root).node.length;
	}
	/** The stretch of a chapter between two offsets, or null when it starts past the end. */
	function offsetRange(doc, from, to) {
		const letters = lettersIn(doc);
		const last = Math.min(letters.node.length, Math.ceil(to)) - 1;
		const first = Math.max(0, Math.floor(from));
		if (last < first) return null;
		const range = doc.createRange();
		range.setStart(letters.nodes[letters.node[first]], letters.at[first]);
		range.setEnd(letters.nodes[letters.node[last]], letters.at[last] + 1);
		return range;
	}
	/**
	* Where one character stands. Beside the hyphen of a broken word Safari gives a letter
	* two boxes, one on each line and maybe on two pages: its own is the last.
	*/
	function letterBox(doc, offset) {
		const range = offsetRange(doc, offset, offset + 1);
		if (!range) return null;
		const boxes = [...range.getClientRects()].filter((box) => box.width > 0 && box.height > 0);
		return boxes.length > 1 ? boxes[boxes.length - 1] : range.getBoundingClientRect();
	}
	/** How many pages ahead of the one on the screen a character is, judged as `screenSpan` judges it. */
	const screensAway = (box, width) => Math.floor(middleX(box) / width);
	/** The text between two offsets, with a space for every gap. */
	function textBetween(doc, from, to) {
		const { node, at, nodes } = lettersIn(doc);
		let text = "";
		for (let index = Math.max(0, from); index < Math.min(node.length, to); index += 1) text += node[index] === node[index - 1] && at[index] === at[index - 1] ? " " : nodes[node[index]].data[at[index]];
		return text;
	}
	/** The word that starts at an offset, without the punctuation after it. */
	function wordRange(doc, offset) {
		const { node, at, nodes } = lettersIn(doc);
		if (offset < 0 || offset >= node.length) return null;
		let end = offset + 1;
		while (end < node.length && !(node[end] === node[end - 1] && at[end] === at[end - 1])) end += 1;
		while (end > offset + 1 && !/[\p{L}\p{N}]/u.test(nodes[node[end - 1]].data[at[end - 1]])) end -= 1;
		return offsetRange(doc, offset, end);
	}
	/** The offsets of the first character on the screen and of the first one after it. Null for a page with no text. */
	function screenSpan(frame, flow) {
		const from = screenStart(frame, flow);
		const to = offsetWhere(frame, (box) => flow === "down" ? middleY(box) > frame.innerHeight : flow === "right" ? middleX(box) > frame.innerWidth : middleX(box) < 0);
		return to > from ? {
			from,
			to
		} : null;
	}
	/** The offset of the first character on the screen or, on a page with no text, after it. */
	function screenStart(frame, flow) {
		return offsetWhere(frame, (box) => flow === "down" ? middleY(box) >= 0 : flow === "right" ? middleX(box) >= 0 : middleX(box) <= frame.innerWidth);
	}
	const middleX = (box) => (box.left + box.right) / 2;
	const middleY = (box) => (box.top + box.bottom) / 2;
	/** Offsets rise along the way the text runs, so the first one whose place `holds` can be found by halving. */
	function offsetWhere(frame, holds) {
		const doc = frame.document;
		const { node } = lettersIn(doc);
		const boxAt = (index) => letterBox(doc, index);
		let low = 0;
		let high = node.length;
		while (low < high) {
			const middle = low + high >> 1;
			if (holds(boxAt(middle))) high = middle;
			else low = middle + 1;
		}
		return low;
	}
	/** The first words from an offset on, cut at a space. */
	function wordsAt(doc, from, length = 90) {
		const text = offsetRange(doc, from, from + length)?.toString() ?? "";
		return (text.length >= length ? text.replace(/\s+\S*$/, "") : text).trim();
	}

// web/src/reader/footnote.ts
	const EPUB = "http://www.idpf.org/2007/ops";
	const kind = (el) => `${el.getAttributeNS(EPUB, "type") ?? el.getAttribute("epub:type") ?? ""} ${el.getAttribute("role") ?? ""}`.toLowerCase();
	const NUMBER = /^[[({]?\s*(\d{1,4}|[ivxlc]{1,6}|[a-z])\s*[\])}]?\.?$/i;
	const SYMBOL = /^[[(]?\s*[*†‡§¶‖#]{1,4}\s*[\])]?$/;
	const BRACKETED = /^[[({].*[\])}]$/;
	/** Whether a link is a note's mark in the text, whether or not the book says so. */
	function isNoteMark(link) {
		const says = kind(link);
		if (/noteref/.test(says)) return true;
		if (/backlink|referrer/.test(says)) return false;
		if (!(link.getAttribute("href") ?? "").includes("#")) return false;
		if (link.closest("aside, [role=\"doc-footnote\"], [role=\"doc-endnote\"], [role=\"doc-endnotes\"], nav, ol, ul, dl, table")) return false;
		const text = (link.textContent ?? "").replace(/\s+/g, " ").trim();
		if (SYMBOL.test(text)) return true;
		if (!NUMBER.test(text)) return false;
		if (BRACKETED.test(text) || link.closest("sup") || link.querySelector("sup")) return raisedOrInText(link);
		for (const el of [
			link,
			link.parentElement,
			link.firstElementChild
		]) {
			if (!el) continue;
			const align = el.ownerDocument.defaultView?.getComputedStyle(el).verticalAlign ?? "";
			if (/super|top/.test(align) || parseFloat(align) > 0) return raisedOrInText(link);
		}
		return false;
	}
	/** A number that starts its paragraph is the note itself, whose link leads back. */
	function raisedOrInText(link) {
		const block = link.closest("p, div, li, td, dd, h1, h2, h3, h4, h5, h6, blockquote");
		if (!block) return true;
		const range = link.ownerDocument.createRange();
		range.setStart(block, 0);
		range.setEndBefore(link);
		return range.toString().trim() !== "";
	}
	const BLOCKS$1 = "p, li, div, aside, section, dd, dt, td, tr, blockquote, h1, h2, h3, h4, h5, h6, br";
	const LONGEST = 4e3;
	/** The words of the note with this id, a paragraph to a line; empty when it is not one: a chapter, say. */
	function noteText(doc, id) {
		let el = doc.getElementById(id) ?? doc.querySelector(`a[name="${CSS.escape(id)}"]`);
		if (!el || el === doc.body) return "";
		if (/^h[1-6]$/i.test(el.localName)) return "";
		if (/^(a|sup|sub|span|b|i|em|strong|small|dt)$/i.test(el.localName)) el = (el.localName.toLowerCase() === "dt" ? el.nextElementSibling : el.closest("aside, li, p, dd, tr, blockquote, div")) ?? el;
		if (el === doc.body || el.querySelector("h1, h2, h3")) return "";
		let text = wordsOf(el);
		const next = el.nextElementSibling;
		if (text.length < 4 && next && !next.querySelector("h1, h2, h3")) text = wordsOf(next);
		return text.length > LONGEST ? "" : text;
	}
	function wordsOf(el) {
		const copy = el.cloneNode(true);
		for (const gone of copy.querySelectorAll("script, style")) gone.remove();
		for (const link of copy.querySelectorAll("a")) {
			const text = (link.textContent ?? "").trim();
			if (/backlink|referrer/.test(kind(link)) || /^[↩↑⏎^←\uFE0E\uFE0F\s]*$/.test(text) || /^(back|return)$/i.test(text)) link.remove();
		}
		for (const block of copy.querySelectorAll(BLOCKS$1)) {
			block.before("\n");
			block.after("\n");
		}
		return (copy.textContent ?? "").split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n").replace(/\s*[↩↑⏎]\uFE0E?\uFE0F?\s*$/, "").replace(/^(?:\[\s*\w{1,4}\s*\]|\(\s*\w{1,4}\s*\)|\d{1,4}\s*[.):]?|[*†‡§¶‖]{1,4})\s+(?=\S)/, "");
	}

// web/src/reader/headings.ts
	const NUMBERED = new RegExp(`^(?:chapter|part|book|section|act|scene|letter|volume|canto|stave)\\s+(?:\\d{1,3}|[ivxlc]{1,8}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty(?:[- ]\\w+)?|thirty(?:[- ]\\w+)?|forty(?:[- ]\\w+)?|the first|the second|the third|the last)\\b`, "i");
	const NAMED = /^(?:prologue|epilogue|introduction|foreword|preface|afterword|conclusion|acknowledge?ments|appendix(?:\s+\w{1,3})?|glossary|bibliography|index|interlude|postscript)[.:]?$/i;
	/** True for "Chapter 4", "PART TWO: The Sea", "Epilogue": lines that say what they are. */
	function saysChapter(text) {
		const line = text.trim();
		if (line.length > 90) return false;
		if (NAMED.test(line)) return true;
		const found = NUMBERED.exec(line);
		if (!found) return false;
		const rest = line.slice(found[0].length);
		return rest === "" || /^\s*[.:–—-]/.test(rest) || /^\s+\p{Lu}/u.test(rest) && !/[.,;]$/.test(rest);
	}
	function looksLikeHeading({ text, scale, bold, centred, name = "" }) {
		const line = text.replace(/\s+/g, " ").trim();
		if (!/[\p{L}\p{N}]/u.test(line) || line.length > 110) return false;
		const caps = line.length > 3 && line === line.toUpperCase() && /\p{Lu}/u.test(line);
		const named = /chap|head|title|(?:^|[^a-z])h[1-4](?:[^a-z]|$)/i.test(name) && !/subtitle-?page|author/i.test(name);
		const signs = [
			scale >= 1.18,
			bold,
			centred,
			caps,
			named
		].filter(Boolean).length;
		if (saysChapter(line)) return signs >= 1;
		if (/[.,;:]$/.test(line) && !/^\p{N}+\.$/u.test(line)) return false;
		if (scale >= 1.45) return signs >= 1;
		return signs >= 2 && (scale >= 1.12 || named || bold && (centred || caps));
	}
	const BLOCKS = "p, div, h1, h2, h3, h4, h5, h6, ul, ol, table, blockquote, figure, section, article, pre, hr";
	/** The size most of the text is set in. */
	function ordinarySize(sizes) {
		let best = 0;
		let most = 0;
		for (const [size, letters] of sizes) if (letters > most) [best, most] = [size, letters];
		return best;
	}
	/** A line's own words are bold when the element is, or when one child in bold holds all of them. */
	function allBold(element, view) {
		if (Number(view.getComputedStyle(element).fontWeight) >= 600) return true;
		const text = element.textContent?.trim();
		return [...element.children].some((child) => child.textContent?.trim() === text && Number(view.getComputedStyle(child).fontWeight) >= 600);
	}
	/** How much text has to come before a heading for it to be worth a page of its own. */
	const ENOUGH = 700;
	/**
	* Marks the headings of a laid-out chapter for the style sheet in
	* `fonts.ts`: `data-heading` keeps one with the text that follows it, and
	* `data-new-page` starts a chapter that shares its file with others on a page
	* of its own.
	*/
	function markHeadings(frame) {
		const doc = frame.document;
		const body = doc.body;
		if (!body || body.dataset.headings) return;
		body.dataset.headings = "marked";
		const lines = [...body.querySelectorAll("p, div")].filter((each) => !each.querySelector(BLOCKS) && !each.closest("li, td, th, figure, blockquote, aside, h1, h2, h3, h4, h5, h6"));
		const sizes = /* @__PURE__ */ new Map();
		const measured = lines.map((element) => {
			const text = element.textContent ?? "";
			const style = frame.getComputedStyle(element);
			const inner = element.children.length === 1 && element.children[0].textContent?.trim() === text.trim() ? element.children[0] : element;
			const size = parseFloat(frame.getComputedStyle(inner).fontSize) || 16;
			sizes.set(size, (sizes.get(size) ?? 0) + text.length);
			return {
				element,
				text,
				size,
				centred: style.textAlign === "center"
			};
		});
		const ordinary = ordinarySize(sizes) || 16;
		for (const { element, text, size, centred } of measured) {
			if (text.length > 160 || !text.trim()) continue;
			if (looksLikeHeading({
				text,
				scale: size / ordinary,
				bold: allBold(element, frame),
				centred,
				name: element.className
			})) element.dataset.heading = saysChapter(text) || size / ordinary >= 1.45 ? "1" : "2";
		}
		const all = [...body.querySelectorAll("h1, h2, h3, [data-heading]")];
		const levelOf = (each) => each.dataset.heading ? Number(each.dataset.heading) : Number(each.localName[1]);
		const said = all.filter((each) => saysChapter(each.textContent ?? ""));
		const level = [1, 2].find((wanted) => all.filter((each) => levelOf(each) === wanted).length > 1);
		const openers = new Set(said.length > 1 ? said : all.filter((each) => levelOf(each) === level));
		let since = 0;
		const walker = doc.createTreeWalker(body, 5);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeType === 3) since += node.data.trim().length;
		else if (openers.has(node)) {
			if (since > ENOUGH) node.dataset.newPage = "";
			since = 0;
		}
	}

// web/src/reader/pagebreaks.ts
	const HEADINGS = "h1,h2,h3,h4,h5,h6,hgroup,[data-heading]";
	/**
	* A long word in a big heading is hyphenated where the language allows,
	* instead of being cut wherever the line ends ("Adventur / es").
	*/
	function tidyHeadings(doc) {
		if (!doc.head || doc.head.querySelector("style[data-books-headings]")) return;
		const style = doc.createElement("style");
		style.setAttribute("data-books-headings", "");
		style.textContent = `h1,h2,h3,h4,h5,h6,hgroup p{-webkit-hyphens:auto;hyphens:auto;hyphenate-limit-chars:6 3 3;-webkit-hyphenate-limit-before:3;-webkit-hyphenate-limit-after:3}${HEADINGS}{break-after:avoid;break-inside:avoid;-webkit-column-break-after:avoid;-webkit-column-break-inside:avoid}:is(${HEADINGS})::after{content:"";display:block;block-size:5rem;margin-block-end:-5rem;visibility:hidden}:is(${HEADINGS}):has(+ :is(${HEADINGS}))::after{block-size:9rem;margin-block-end:-9rem}p,li,blockquote{orphans:2;widows:2}figure,img,svg,tr{break-inside:avoid;-webkit-column-break-inside:avoid}[data-new-page]{break-before:column;-webkit-column-break-before:always}@supports not ((break-before:column) or (-webkit-column-break-before:always)){[data-new-page]{break-inside:auto}[data-new-page]::before{content:"";display:block;block-size:80vh;margin-block-end:-80vh;break-inside:avoid;visibility:hidden}}`;
		doc.head.append(style);
	}

// web/src/reader/pagefit.ts
/** Kinds of box that a browser never cuts between two pages, and what each can be instead. */
	const CUTTABLE = {
		"inline-block": "block",
		"inline-table": "table",
		"inline-flex": "block",
		"inline-grid": "block"
	};
	const WHOLE = "img,svg,svg *,video,audio,iframe,canvas,object,embed,math,math *,br,hr";
	const SOMETHING = "img,svg,image,video,audio,iframe,canvas,object,embed,math,table,hr,input";
	/**
	* A box that may not be cut and is taller than the page loses everything past
	* the page's foot. Some books put all of their text into one such box: those
	* are turned into ones that run on from page to page.
	*/
	function cutTallBoxes(frame) {
		const doc = frame.document;
		if (!doc.body) return;
		const columns = frame.getComputedStyle(doc.documentElement);
		const paged = parseFloat(columns.columnWidth) > 0 || parseInt(columns.columnCount) > 0;
		let changed = 0;
		for (const element of doc.body.querySelectorAll("*")) {
			if (element.getBoundingClientRect().height <= frame.innerHeight + 1 || element.matches(WHOLE)) continue;
			const style = frame.getComputedStyle(element);
			if (paged && element.localName === "table" && /table/.test(style.display)) {
				force(element, { display: "table" });
				if (element.getBoundingClientRect().height > frame.innerHeight + 1) rowsApart(element);
				changed += 1;
				continue;
			}
			if (paged && style.display === "table-cell") {
				const row = element.parentElement;
				for (const part of [row, ...row.children]) force(part, {
					display: "block",
					width: "auto"
				});
				changed += 1;
				continue;
			}
			const instead = CUTTABLE[style.display];
			if (instead) element.style.setProperty("display", instead, "important");
			const clipped = paged && /auto|scroll|hidden|clip/.test(style.overflowY);
			if (clipped) element.style.setProperty("overflow", "visible", "important");
			if ((instead || clipped) && (changed += 1) > 50) return;
		}
	}
	/** How wide a box is. One that runs on over several pages lies in a piece on each: its whole box is as wide as all of them. */
	const widthOf = (element) => Math.max(0, ...[...element.getClientRects()].map((piece) => piece.width));
	const force = (element, rules) => {
		for (const [name, value] of Object.entries(rules)) element.style.setProperty(name, value, "important");
	};
	/** Makes each row of a table a table of its own, with the columns as wide as they were, so that a page can end between two. */
	function rowsApart(table) {
		if (framesText(table)) return asBlocks(table);
		const rows = [...table.rows].map((row) => {
			const wide = row.getBoundingClientRect().width || 1;
			return {
				row,
				cells: [...row.cells].map((cell) => ({
					cell,
					part: cell.getBoundingClientRect().width / wide * 100
				}))
			};
		});
		for (const part of [
			table,
			...table.tBodies,
			table.tHead,
			table.tFoot
		]) if (part) force(part, { display: "block" });
		for (const { row, cells } of rows) {
			force(row, {
				display: "table",
				"table-layout": "fixed",
				width: "100%"
			});
			for (const { cell, part } of cells) force(cell, { width: `${part.toFixed(2)}%` });
		}
	}
	/** A table that only frames the text, with everything in one column or more tables inside, is no table. */
	const framesText = (table) => table.querySelector("table") !== null || [...table.rows].every((row) => row.cells.length < 2);
	/** A table's cells one under the other, as ordinary text. */
	function asBlocks(table) {
		const rows = [...table.rows];
		for (const part of [
			table,
			...table.tBodies,
			...rows,
			...rows.flatMap((row) => [...row.cells])
		]) force(part, {
			display: "block",
			width: "auto"
		});
	}
	/**
	* Safari lets a table given a width in pixels stay wider than its column, whatever
	* the style sheet says, and any browser lets one whose cells are. Once a chapter is
	* laid out, a table or a formula that runs past the column is made to fit it, one
	* step at a time, so that no text is cut off.
	*/
	function fitWide(frame) {
		const doc = frame.document;
		const root = doc.documentElement;
		if (!root || frame.getComputedStyle(root).writingMode.startsWith("vertical")) return;
		const edges = doc.body ? frame.getComputedStyle(doc.body) : null;
		const margins = edges ? [
			edges.paddingLeft,
			edges.paddingRight,
			edges.marginLeft,
			edges.marginRight
		].reduce((sum, each) => sum + (parseFloat(each) || 0), 0) : 0;
		const column = (parseFloat(frame.getComputedStyle(root).columnWidth) || frame.innerWidth) - margins;
		if (!(column > 0)) return;
		const fits = (element) => widthOf(element) <= column + 1;
		for (const table of doc.querySelectorAll("table")) {
			if (fits(table)) continue;
			const cells = [...table.rows].flatMap((row) => [...row.cells]);
			if (framesText(table)) {
				asBlocks(table);
				continue;
			}
			force(table, {
				width: "100%",
				"min-width": "0"
			});
			for (const cell of cells) force(cell, {
				width: "auto",
				"min-width": "0"
			});
			if (fits(table) || shrink(table, column, 75)) continue;
			force(table, {
				display: "block",
				"overflow-x": "auto"
			});
			if (table.getBoundingClientRect().height <= frame.innerHeight) continue;
			force(table, {
				display: "table",
				"overflow-x": "visible",
				"overflow-wrap": "anywhere"
			});
			if (!fits(table)) shrink(table, column, 55);
		}
		for (const formula of doc.querySelectorAll("math")) if (!fits(formula)) shrink(formula, column, 55);
	}
	/** Sets something in letters small enough for the column, down to `least` per cent. False when it still does not fit. */
	function shrink(element, column, least) {
		let size = 100;
		for (let round = 0; round < 3 && size > least; round += 1) {
			size = Math.max(least, Math.floor(size * column / widthOf(element)));
			force(element, { "font-size": `${size}%` });
			if (widthOf(element) <= column + 1) return true;
		}
		if (least >= 75) element.style.removeProperty("font-size");
		return false;
	}
	/** No words, and nothing to look at. */
	const isBlank = (node) => node.nodeType === 3 ? !node.data.trim() : node.nodeType !== 1 || !node.textContent?.trim() && !node.matches(SOMETHING) && !node.querySelector(SOMETHING);
	/** Takes away the room of the empty lines that end at `node`, but not the elements: a link may lead to one. */
	function closeUp(node) {
		for (; node && isBlank(node); node = node.previousSibling) {
			if (node.nodeType !== 1) continue;
			const element = node;
			if (element.localName === "br") element.style.setProperty("display", "none", "important");
			else element.style.cssText += ";block-size:0!important;min-block-size:0!important;margin-block:0!important;padding-block:0!important;border:0!important;overflow:hidden!important";
		}
	}
	/**
	* Empty lines at the end of a chapter are only there to keep it apart from the
	* next one. Where the next one begins on a page of its own they are not
	* needed, and can come out as a page with nothing on it.
	*/
	function closeEmptyEnds(frame) {
		const body = frame.document.body;
		if (!body || !body.textContent?.trim()) return;
		let last = body;
		while (last?.lastChild && !isBlank(last)) {
			closeUp(last.lastChild);
			last = [...last.childNodes].reverse().find((each) => !isBlank(each)) ?? null;
		}
		for (const heading of body.querySelectorAll("h1,h2,h3,[data-new-page]")) {
			if (!/page|column|always|left|right|recto|verso/.test(frame.getComputedStyle(heading).breakBefore) && !("newPage" in heading.dataset)) continue;
			let start = heading;
			while (start !== body && [...before(start)].every(isBlank)) {
				closeUp(start.previousSibling);
				start = start.parentNode;
			}
			if (start !== body) closeUp(start.previousSibling);
		}
	}
	function* before(node) {
		for (let each = node.previousSibling; each; each = each.previousSibling) yield each;
	}

// web/src/reader/titles.ts
	const TITLE_FONT = "Earmark Title";
	const MARK = "data-books-titles";
	const OUTSIDE = ":not(table *, aside *, figure *, li *, blockquote *)";
	const ROOT = ":root:root:root ";
	const BIG = `${ROOT}:is(h1,h2,[data-heading="1"])${OUTSIDE}`;
	const SMALL = `${ROOT}:is(h3,[data-heading="2"])${OUTSIDE}`;
	const RULES = `${BIG},${SMALL}{font-family:"${TITLE_FONT}","Arial Narrow",sans-serif!important;font-weight:800!important;font-style:normal!important;font-variant:normal!important;letter-spacing:-.012em!important;word-spacing:.06em!important;text-align:start!important;text-indent:0!important;color:var(--earmark-title)!important;hyphens:manual!important;-webkit-hyphens:manual!important;text-wrap:pretty}${BIG}{font-size:min(3rem,13vw)!important;line-height:1!important;margin-block-start:.15em!important;margin-block-end:1.1rem!important}${SMALL}{font-size:min(1.5rem,8vw)!important;line-height:1.1!important}:is(${BIG},${SMALL}) :not(sup,sub,img,svg,svg *){font-family:inherit!important;font-weight:inherit!important;font-style:inherit!important;font-variant:inherit!important;letter-spacing:inherit!important;color:inherit!important}${BIG}:has(+ :is(h1,h2,h3,[data-heading])){margin-block-end:.4rem!important}`;
	/** Whether a colour, as the page says it, is a dark one. */
	function isDark(colour) {
		const parts = colour.startsWith("#") ? [
			1,
			3,
			5
		].map((at) => Number.parseInt(colour.slice(at, at + 2), 16)) : (colour.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
		if (parts.length < 3 || parts.some(Number.isNaN)) return false;
		return (parts[0] * 299 + parts[1] * 587 + parts[2] * 114) / 1e3 < 118;
	}
	const pageColour = (root) => root.style.getPropertyValue("--USER__backgroundColor").trim();
	/** Sets a chapter's names in the app's lettering, or with null leaves them as the book has them. `page` is the page's colour, when the page may not know it yet. */
	function styleTitles(doc, look, page) {
		const root = doc.documentElement;
		const there = doc.head?.querySelector(`[${MARK}]`);
		if (!look) return there?.remove();
		if (!doc.head) return;
		const colour = isDark(page ?? pageColour(root)) ? look.dark : look.light;
		if (root.style.getPropertyValue("--earmark-title") !== colour) root.style.setProperty("--earmark-title", colour);
		if (there) return;
		const style = doc.createElement("style");
		style.setAttribute(MARK, "");
		style.textContent = RULES;
		doc.head.append(style);
	}

// web/src/reader/names.ts
	const NAME = "earmark-names";
	/** A place carried over from another edition of the book may be this far off. */
	const NEAR = 80;
	/** How far beside a name a finger may come down. */
	const SLACK = 6;
	const shown = /* @__PURE__ */ new WeakMap();
	const letter = (text) => text !== void 0 && /[\p{L}\p{N}]/u.test(text);
	/** Where one of these words stands nearest to a place, and which; the longest of those that begin there. */
	function findName(text, near, words) {
		let best = null;
		for (const word of words) {
			if (!word) continue;
			for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
				if (letter(text[at - 1]) || letter(text[at + word.length])) continue;
				const nearer = best ? Math.abs(at - near) - Math.abs(best.at - near) : -1;
				if (nearer < 0 || nearer === 0 && word.length > best.word.length) best = {
					at,
					word
				};
			}
		}
		return best;
	}
	/** Underlines these names in a chapter, in place of those from before; in browsers that can mark text without changing the page. */
	function markNames(frame, marks) {
		const { document: doc } = frame;
		const inside = frame;
		const highlights = inside.CSS?.highlights;
		if (!highlights || !inside.Highlight || !doc.body) return;
		const key = JSON.stringify(marks);
		const before = shown.get(doc);
		if (before ? before.key === key && before.names.every((each) => each.range.startContainer.isConnected) : marks.length === 0) return;
		const names = [];
		for (const mark of marks) {
			const from = Math.max(0, mark.at - NEAR);
			const found = findName(textBetween(doc, from, mark.at + 160), mark.at - from, mark.words);
			const range = found && offsetRange(doc, from + found.at, from + found.at + found.word.length);
			if (range) names.push({
				id: mark.id,
				text: found.word,
				range
			});
		}
		shown.set(doc, {
			key,
			names
		});
		if (names.length === 0) return highlights.delete(NAME);
		if (doc.head && !doc.head.querySelector("style[data-names]")) {
			const style = doc.createElement("style");
			style.setAttribute("data-names", "");
			style.textContent = `::highlight(${NAME}){text-decoration:underline dotted rgb(74,163,150);text-decoration-thickness:2px;text-underline-offset:.2em}`;
			doc.head.append(style);
		}
		highlights.set(NAME, new inside.Highlight(...names.map((each) => each.range)));
	}
	/** The underlined name at a point of the chapter's window, if there is one. */
	function nameAt(doc, x, y) {
		for (const { id, text, range } of shown.get(doc)?.names ?? []) for (const box of range.getClientRects()) if (x >= box.left - SLACK && x <= box.right + SLACK && y >= box.top - SLACK && y <= box.bottom + SLACK) return {
			id,
			text
		};
		return null;
	}

// web/src/reader/wash.ts
/** The kinds of passage that are washed with colour without touching the page. */
	const COLOURS = {
		/** The sentence being read out. */
		voice: "rgba(245,184,61,.38)",
		/** The word being said, over its sentence. */
		word: "rgba(245,184,61,.6)",
		/** What was said while the listener's mind was elsewhere. */
		missed: "rgba(74,163,150,.26)"
	};
	/** Washes a passage, or takes the wash away; in browsers that can mark text without changing the page. */
	function markPassage(frame, kind, range) {
		if (frame.closed) return;
		const inside = frame;
		const marks = inside.CSS?.highlights;
		if (!marks || !inside.Highlight) return;
		const name = `earmark-${kind}`;
		if (!range) return marks.delete(name);
		const { head } = frame.document;
		if (head && !head.querySelector(`style[data-wash="${kind}"]`)) {
			const style = frame.document.createElement("style");
			style.setAttribute("data-wash", kind);
			style.textContent = `::highlight(${name}){background-color:${COLOURS[kind]}}`;
			head.append(style);
		}
		const mark = new inside.Highlight(range);
		if (kind === "word") mark.priority = 1;
		marks.set(name, mark);
	}

// web/src/reader/inpage.ts
	const root = document.documentElement;
	const style = () => getComputedStyle(root);
	const vertical = () => style().writingMode.startsWith("vertical");
	const scrolls = () => root.style.getPropertyValue("--USER__view").trim() === "readium-scroll-on";
	const flow = () => scrolls() ? "down" : style().direction === "rtl" ? "left" : "right";
	let total = 0;
	/** The link pressed last, which the app asks about before it goes anywhere. */
	let pressed = null;
	addEventListener("click", (event) => {
		pressed = event.target?.closest?.("a[href]") ?? null;
	}, true);
	/** When a finger last came down on something that answers to it itself. */
	let answered = 0;
	addEventListener("pointerdown", (event) => {
		answered = event.target?.closest?.("a[href], button, input, select, textarea, label, summary, audio, video, [onclick], [role=button]") ? Date.now() : 0;
	}, true);
	/** The underlined name a finger came down on last, and when. */
	let named = null;
	addEventListener("pointerdown", (event) => {
		const found = event.target?.closest?.("a[href]") ? null : nameAt(document, event.clientX, event.clientY);
		named = found && {
			...found,
			when: Date.now()
		};
	}, true);
	Object.assign(window, { earmark: {
		/** The stretch of the chapter's text on the screen, and its first words, as JSON; empty when there is none. */
		here() {
			if (vertical() || !document.body) return "";
			const span = screenSpan(window, flow());
			if (!span) return "";
			total ||= textLength(document.body);
			return JSON.stringify({
				...span,
				total,
				words: wordsAt(document, span.from)
			});
		},
		/** Shows the page with this character of the chapter on it. */
		goTo(offset) {
			if (vertical()) return false;
			const box = letterBox(document, offset);
			if (!box) return false;
			const scroller = document.scrollingElement ?? root;
			if (scrolls()) {
				if (box.top < 0 || box.bottom > innerHeight) scroller.scrollTo({
					top: box.top + scrollY - 40,
					behavior: "instant"
				});
			} else {
				const left = Math.floor(((box.left + box.right) / 2 + scrollX) / innerWidth) * innerWidth;
				if (Math.abs(left - scrollX) > 1) scroller.scrollTo({
					left,
					behavior: "instant"
				});
			}
			return true;
		},
		/** Washes a passage with colour: the sentence being read out, or what was missed. `to` at or before `from` takes it away. */
		wash(kind, from, to) {
			markPassage(window, kind, to > from ? offsetRange(document, from, to) : null);
		},
		/** Marks the word that starts at a character, which is being said; below 0 for none. */
		word(offset) {
			markPassage(window, "word", offset < 0 ? null : wordRange(document, offset));
		},
		/** How many pages ahead a character is (0: on the screen), and where the chapter now stands, as JSON; empty when it has no such character. */
		away(offset) {
			if (vertical() || !document.body) return "";
			const box = letterBox(document, offset);
			if (!box) return "";
			if (scrolls()) return JSON.stringify({
				away: box.top < 0 ? -1 : box.bottom > innerHeight ? 1 : 0,
				at: Math.round(scrollY)
			});
			return JSON.stringify({
				away: screensAway(box, innerWidth),
				at: Math.round(scrollX)
			});
		},
		/** Underlines the names of people the reader has met; none takes the lines away. */
		names(marks) {
			markNames(window, marks);
		},
		/** The underlined name that was just tapped, as JSON; empty when there was none. */
		nameTapped() {
			const name = named && Date.now() - named.when < 1500 ? JSON.stringify({
				id: named.id,
				text: named.text
			}) : "";
			named = null;
			return name;
		},
		/** Whether the last tap was on something that answers to it itself. */
		pressedSomething() {
			return Date.now() - answered < 1500;
		},
		/** Whether the link just pressed is a footnote's mark. */
		onNoteMark() {
			return pressed !== null && isNoteMark(pressed);
		},
		/** The words of a note, in this chapter or in the file given; empty when it is not one. */
		note(id, html) {
			return noteText(html === void 0 ? document : new DOMParser().parseFromString(html, "text/html"), id);
		}
	} });
	tidyHeadings(document);
	/** Said by the app before the page is loaded: the cover's colours for the names of chapters. */
	const titles = window.earmarkTitles;
	const settle = () => {
		markHeadings(window);
		if (vertical()) return;
		if (titles) {
			styleTitles(document, titles);
			new MutationObserver(() => styleTitles(document, titles)).observe(root, {
				attributes: true,
				attributeFilter: ["style"]
			});
		}
		closeEmptyEnds(window);
		const fit = () => {
			fitWide(window);
			cutTallBoxes(window);
		};
		fit();
		setTimeout(fit, 400);
		addEventListener("resize", fit);
	};
	if (document.readyState === "complete") settle();
	else addEventListener("load", settle);

})();