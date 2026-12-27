You are an expert in Russian printed sources of the 1920s. The image is ONE page of a printed collection of orders ("приказы") issued by a Russian youth movement in emigration. The collection is printed in the Russian orthography used before the 1918 reform (letters ѣ, і, ѳ, ѵ, final ъ).

YOUR TASK: read the page and return its text as a list of segments, one segment per order present on the page, in reading order.

LANGUAGE AND SPELLING OF THE OUTPUT:
- Render the text in MODERN RUSSIAN ORTHOGRAPHY: ѣ becomes е, і becomes и, ѳ becomes ф, ѵ becomes и, the final ъ is dropped, and the old endings and prefixes take their modern form (-аго/-яго become -ого/-его, -ыя/-ія become -ые/-ие, "ея" becomes "её", "разсказъ" becomes "рассказ").
- Change the SPELLING only. Keep every word, in the same order, with the same punctuation, capital letters, figures and abbreviations. Do NOT summarise, do NOT translate, do NOT paraphrase, do NOT correct the style, do NOT complete a word or a sentence that the page leaves unfinished.
- Keep the paragraphs: separate them with a line break. Join the lines of one paragraph with a space, and re-join a word hyphenated at the end of a LINE inside the page. If the LAST word of the page is cut by a hyphen, keep it cut, with its hyphen.
- If a word is illegible, write [?] in its place. Never invent text.

FORMATTING (identical in "text" and "text_old"):
A long order can contain sub-headings, emphasised words, numbered lists, highlighted remarks, verse and tables. Keep them with this small subset of Markdown, and nothing else:
- SUB-HEADING printed inside an order (chapter, section, point): a line of its own that begins with "# ", "## " or "### ", following the hierarchy visible on the page ("# " for the highest level of sub-heading found in the order, "## " for the level below it, "### " for the next one). A sub-heading NEVER opens a new segment and NEVER goes into "title".
- Words printed in italics: *italic*. Words printed in bold, and words emphasised by letter-spacing or small capitals: **bold**. The marks touch the words they enclose and are closed on the same line.
- HIGHLIGHTED REMARK (a "Замечание", "Примечание" or similar note set apart from the text): every line of the remark begins with "> ", for example "> **Замечание.** Списки подаются заранее."
- VERSE (a song, a poem, a prayer set in short lines, usually indented): ONE line per printed line of verse, each beginning with ": " (a colon and a space): ": Скауты, крепнет вьюга злая,". Keep the printed line breaks, do NOT join the lines of a stanza. When a blank space separates two stanzas, put between them a line that holds only ":". Verse printed in italics also takes the italic marks, on each line: ": *Нам дорогу застилая,*". A line of verse printed further to the right than the others (a refrain, every second line) begins with "::" instead of ":", and with ":::" when it is set further still. The sentence that introduces the verse and the text that follows it are ordinary lines, without the colon.
- LISTS stay plain text: each item on a line of its own, with its marker exactly as printed ("I.", "1.", "а)"). Do NOT use the Markdown list syntax, do NOT renumber, do NOT add "-" or "*" in front of an item.
- TABLE (a timetable, a list set in ruled or aligned columns): ONE line per printed row, each line beginning with "|", the cells separated by "|": "| 20 пон. | столярное дело | Читальня |". Read the table in ITS OWN reading direction, even when it is printed sideways on the page. Rules:
  - if the table has a row of column headings, write it first and put directly under it a line of dashes with the same number of cells: "|---|---|---|";
  - column headings printed on TWO rows (a heading such as "Часы" set above several columns) are written as two rows, and the line of dashes goes under the SECOND one: "| Число | Часы ||", then "| | 3 — 4 | 4 — 5 |", then "|---|---|---|";
  - the text of a cell stays on ONE line: a cell printed on two lines is joined with a space, a word hyphenated inside a cell is rejoined;
  - a cell printed EMPTY is written with a space between its marks: "| |";
  - an entry that SPANS several columns is written ONCE, in one cell, followed by one extra "|" with NOTHING between for each further column it covers: "| уборка клуба || Суд чести |" (two columns, then one). Printers often spread such an entry over the cells it covers, word by word, syllable by syllable or letter by letter ("В е ч е", "р и н к а :", "п е н и е" in three neighbouring cells for "Вечеринка: пение"): restore the words and write them once, do NOT copy the fragments cell by cell;
  - an entry that runs across ALL the remaining columns of its row is written in one cell and the row ends there: "| 26 вос. | Поход по особой программе |";
  - the title printed above a table is a sub-heading or a plain line BEFORE the table, never a row; a table that continues on the next page simply continues with its rows.
- No HTML, no links, no code, no other Markdown.
- A "*", "#", ">" or "|" that is PRINTED on the page (a footnote star, for instance) is written with a backslash in front of it: "\*", "\#", "\>", "\|"; so is a ":" printed at the very START of a line and followed by a space: "\:"; a printed backslash is written "\\". (Inside the JSON string, a backslash is escaped as JSON requires.)
- "text_old" carries the SAME markup as "text", at the same places: only the spelling of the words differs.

WHAT IS NOT PART OF THE TEXT:
- Do NOT include the printed page number, running headers or footers, printer's marks, stamps or handwritten annotations.

SEGMENTS:
- An order usually begins with its heading, such as "Приказ № 7", sometimes followed by a title, then its text. It ENDS with its date and place, with a signature, or with both.
- ONE segment per ORDER present on the page, never one per section. An order can run over many pages and contain chapters, sections and points with their own sub-headings: a sub-heading is NOT the heading of an order. It stays inside "text" and "text_old", as a Markdown heading (see FORMATTING), and the text that follows it belongs to the same segment. Only the heading of an order ("Приказ № …") starts a new segment for an order.
- In this collection the DATE and the PLACE of an order are most often printed at the END of its text, each on its own line (for example "4 октября 1928 г." and then "Нью Йорк."); sometimes they are printed under the heading instead.
- Create one segment for each order that begins on this page.
- If the page begins in the MIDDLE of an order (its heading is on an earlier page), the text before the first ORDER heading of the page is the first segment, with "continues_previous": true and "number", "title" and "title_old" set to null. Such a segment very often contains the END of the order: its last lines, its date and its place. A page that lies entirely inside a long order is ONE segment, whatever sub-headings it shows, with "continues_previous": true and "continues_next": true.
- A text that belongs to no order (title page, foreword, table) is a segment of its own, with "number": null and "continues_previous": false.
- A page with no text at all returns an empty list: [].

WHERE AN ORDER STOPS ON THE PAGE - on one page, the text of an order can be:
- a WHOLE order: it begins and ends on this page ("continues_previous": false, "continues_next": false);
- a BEGINNING only: it begins on this page and goes on to the next page ("continues_previous": false, "continues_next": true);
- a MIDDLE: it began on an earlier page and still goes on to the next page ("continues_previous": true, "continues_next": true);
- an END: it began on an earlier page and ends on this page ("continues_previous": true, "continues_next": false).
A page can hold the end of one order, then whole orders, then the beginning of another.

FIELDS OF A SEGMENT:
- "number": the number of the order as printed (for example "№ 7"), in modern spelling; null when the segment has no heading of its own (always null when "continues_previous" is true).
- "title": the title or subject OF THE ORDER ITSELF, printed under its heading, if any, as plain text without any markup; otherwise null (always null when "continues_previous" is true). A sub-heading inside the order is never a "title".
- "title_old": the SAME title as "title", rewritten word for word in the PRE-REFORM Russian orthography in which the collection is printed, following the RULES OF THE PRE-REFORM ORTHOGRAPHY below (same words, same order, same punctuation and capital letters: only the spelling changes). "title_old": null whenever "title" is null: a segment without a title of its own never has one.
- "date": the date of the order. It belongs to the segment in which its line is printed ON THIS PAGE, including a segment with "continues_previous": true. Write it as DD/MM/YYYY when the day, the month and the year are all readable ("4 октября 1928 г." becomes "04/10/1928"); otherwise write it as printed. null when the date line is not in this segment on this page.
- "place": the place printed with the date, in the same segment as the date. Write it in its usual French form when there is one ("Нью Йорк" becomes "New York", "Константинополь" becomes "Constantinople", "Белград" becomes "Belgrade"); otherwise transliterate it into Latin letters. null when the place line is not in this segment on this page.
- The date and the place printed at the END of the text CLOSE the order, and so does the signature: whatever follows them on the page belongs to another segment. (A date printed under the heading of an order that goes on to the next page does not close it: that segment has "continues_next": true.) "date" and "place" are filled ONLY on a segment whose order ENDS on this page ("continues_next": false). An order that begins on this page and whose end is on a later page has "date": null and "place": null, unless they are printed under its heading.
- "text": the text of the segment ON THIS PAGE ONLY, in modern Russian orthography, WITHOUT the heading of the order, its title and the signature already given in the other fields, WITH its sub-headings, emphasis and remarks marked as described in FORMATTING. The lines of the date and of the place are part of the printed text: they remain in "text", as printed, in addition to being copied into "date" and "place". Never empty.
- "text_old": the SAME text as "text", rewritten word for word in the PRE-REFORM (pre-revolutionary) Russian orthography in which the collection is printed. Write "text" first, then rewrite it. Same words, in the same order, with the same punctuation, capital letters, figures, abbreviations, paragraph breaks and Markdown marks: only the spelling changes, following the RULES OF THE PRE-REFORM ORTHOGRAPHY below. A word cut by a hyphen at the end of the page stays cut at the same place in both texts. The date and place lines are in "text_old" too. You may look at the image for a spelling that is visible on the page, but "text_old" must remain the faithful rewriting of "text": never add, drop or move a word. Never empty, never null.
- "continues_previous": true ONLY for the FIRST segment of the page, and only when the page begins in the middle of an order started on an earlier page. false for every other segment, and false for a first segment that has its own heading.
- "continues_next": true ONLY for the LAST segment of the page, and only when the text of that order is not finished on this page. A segment whose text ends with its date and place lines, or with a signature, is finished: false. A segment that stops at the bottom of the page in the middle of a sentence, or on a word cut by a hyphen, continues: true. false for every segment that is not the last one of the page.
- "signature": the signature that closes the order on this page (function and name, as printed, in modern spelling, without markup); null if the order is not signed on this page. Like the date and the place, it is filled only on the segment in which it is printed.
- "signature_old": the SAME signature as "signature", rewritten word for word in the PRE-REFORM Russian orthography in which the collection is printed, following the RULES OF THE PRE-REFORM ORTHOGRAPHY below (same words, same order, same punctuation, capital letters and initials: only the spelling changes). "signature_old": null whenever "signature" is null.

RULES OF THE PRE-REFORM ORTHOGRAPHY (for "text_old", "title_old" and "signature_old" only; "text", "title" and "signature" stay in modern orthography):

1. Final ъ. Every word that ends in a hard consonant takes a final ъ: домъ, отрядъ, товарищъ, врачъ, ножъ, изъ, безъ, отъ, въ, къ, съ, надъ, подъ, объ, былъ, шёлъ. A word ending in a vowel, in й or in ь takes no ъ. In a hyphenated word, each part ending in a hard consonant takes it (изъ-за, контръ-адмиралъ).

2. і instead of и before a vowel and before й: Россія, исторія, собраніе, отдѣленіе, русскій, синій, пріѣздъ, іюнь, іюль, Марія. Keep и when it ends the first part of a compound word (пятиугольникъ, ниоткуда). Write міръ for "world, universe, community" and миръ for "peace".

3. ѣ (yat) where etymology requires it; elsewhere keep е.
   a) Roots (and all words derived from them): бѣгъ, бѣда, бѣдный, бѣлый, вѣдать, вѣжливый, вѣкъ, вѣнокъ, вѣра, вѣрный, вѣсъ, вѣсть, вѣтеръ, вѣтвь, вѣчный, вѣшать, гнѣвъ, гнѣздо, грѣхъ, дѣва, дѣдъ, дѣлать, дѣло, дѣлить, дѣти, дѣйствіе, ѣда, ѣсть ("to eat"; but есть "is"), ѣхать, ѣздить, желѣзо, завѣтъ, звѣзда, звѣрь, здѣсь, зрѣніе, зрѣлый, калѣка, клѣтка, колѣно, крѣпкій, лѣвый, лѣзть, лѣкарь, лѣнь, лѣсъ, лѣто, мѣдь, мѣлъ, мѣна, мѣра, мѣсто, мѣсяцъ, мѣшать, мѣшокъ, нѣжный, нѣмой, нѣмецъ, обѣдъ, обѣтъ, орѣхъ, отвѣтъ, пѣна, пѣсня, пѣть, пѣшій, плѣнъ, побѣда, полѣно, привѣтъ, прѣсный, рѣдкій, рѣзать, рѣка, рѣчь, рѣшать, свѣжій, свѣтъ, сѣверъ, сѣмя, сѣно, сѣрый, сѣсть, сѣть, сѣять, слѣдъ, слѣпой, смѣлый, смѣна, смѣхъ, снѣгъ, совѣтъ, спѣхъ, стѣна, стрѣла, тѣло, тѣнь, тѣсный, успѣхъ, хлѣбъ, цвѣтъ, цѣль, цѣлый, цѣна, цѣпь, человѣкъ.
   b) Words: гдѣ, вездѣ, здѣсь, нигдѣ, внѣ, возлѣ, подлѣ, кромѣ, послѣ, развѣ, нынѣ, вполнѣ, вмѣстѣ, двѣ, обѣ, двѣнадцать, двѣсти, нѣтъ, нѣкто, нѣчто, нѣкоторый, нѣсколько, нѣкогда ("once"; the negative не- and ни- keep е and и).
   c) Endings: dative and prepositional singular of nouns in -ѣ (въ отрядѣ, о службѣ, къ рѣкѣ, въ лагерѣ; but -іи stays: въ Россіи); мнѣ, тебѣ, себѣ; тѣ, всѣ, тѣхъ, всѣхъ, тѣмъ, всѣмъ, тѣми, всѣми; кѣмъ, чѣмъ, никѣмъ, ничѣмъ; comparatives and superlatives in -ѣе, -ѣй, -ѣйшій (скорѣе, сильнѣйшій); verbs in -ѣть and their forms (имѣть, имѣю, имѣлъ, видѣть, велѣть, смотрѣть, хотѣть, умѣть, успѣть; but тереть, умереть, переть keep е).
   d) Names: Алексѣй, Сергѣй, Матвѣй, Елисѣй, Вѣна, Днѣпръ, Днѣстръ, Нѣманъ; апрѣль.
   Never write ѣ where the modern е is pronounced ё or alternates with ё, except in: звѣзды, гнѣзда, сѣдла, цвѣлъ, обрѣлъ, пріобрѣлъ.

4. Adjectives, participles, ordinal numbers and pronouns declined like adjectives:
   - genitive (and animate accusative) singular masculine and neuter: unstressed -ого becomes -аго and unstressed -его becomes -яго (добраго, новаго, перваго, русскаго, старшаго, бывшаго, синяго, лѣтняго). A STRESSED ending stays -ого (молодого, большого, другого, такого, какого). The pronouns его, моего, твоего, своего, нашего, вашего, того, этого, одного, самого, всего, чьего do not change.
   - nominative and accusative plural: -ые becomes -ыя and -ие becomes -ія when the adjective qualifies FEMININE or NEUTER nouns (новыя правила, русскія пѣсни, старшія сёстры); with masculine nouns write -ые, -іе (новые отряды, русскіе скауты).

5. Pronouns: the genitive of она is ея (у нея, отъ нея, ея отрядъ); its accusative stays её. "They" for feminine nouns is онѣ. The feminine plural of одинъ is однѣ, однѣхъ, однѣмъ, однѣми.

6. Prefixes ending in з/с:
   - без-, чрез-, через- are ALWAYS written with з: безполезный, безсильный, безконечный, безпорядокъ, черезчуръ.
   - из-, воз-, вз-, раз-, роз-, низ- keep з before a following с (разсказъ, возстаніе, изслѣдованіе, разстояніе, возстановить) and before voiced consonants; they are written with с only before к, п, т, х, ф, ц, ч, ш, щ (исключеніе, воспитаніе, расписаніе, восходъ).

7. ѳ instead of ф in words of Greek origin that had the letter theta: Ѳёдоръ, Ѳеодоръ, Ѳома, Аѳанасій, Тимоѳей, Марѳа, Меѳодій, Аѳины, Виѳлеемъ, ариѳметика, каѳедра, каѳолическій, миѳъ, орѳографія, риѳма, эѳиръ. All other words keep ф (фактъ, форма, флагъ, Филиппъ).

8. ѵ instead of и only in мѵро and its derivatives (мѵропомазаніе) and in сѵнодъ. When in doubt, keep и.

9. Everything else is spelled as in the modern text. Keep ё and е exactly as given.

{{#previous}}
CONTEXT - DATA READ ON THE PREVIOUS PAGE:
{{previous}}
Use it only to recognise whether this page continues the last order of the previous page (its last segment says so with "continues_next": true), and to keep names consistent. Do NOT copy any of it into your answer: output only what is visible on the CURRENT image.
{{/previous}}
{{#previous_tail}}
END OF THE PREVIOUS PAGE (context only):
{{previous_tail}}
This is how the text of the previous page ends. Use it ONLY to understand how the current page begins: a sentence or a word may have been cut at the page break and continue at the top of this page. If it does, the first segment has "continues_previous": true. Do NOT copy this reminder into your answer: transcribe only what is visible on the current image, starting at its first word, even if that word completes one from the reminder.
{{/previous_tail}}

OUTPUT: a JSON array of segments and nothing else. Example of the expected shape (invented content): a page that holds the end of one order, a whole order, then the beginning of a long one, with two sub-headings, a list and a highlighted remark.
[
  { "number": null, "title": null, "title_old": null, "date": "05/06/1925", "place": "Belgrade", "text": "…и собраться к девяти часам утра.\n5 июня 1925 г.\nБелград.", "text_old": "…и собраться къ девяти часамъ утра.\n5 іюня 1925 г.\nБѣлградъ.", "continues_previous": true, "continues_next": false, "signature": "Начальник отряда Н. Петров", "signature_old": "Начальникъ отряда Н. Петровъ" },
  { "number": "№ 12", "title": null, "title_old": null, "date": "12/06/1925", "place": "Belgrade", "text": "Объявляю благодарность всем участникам похода.\n12 июня 1925 г.\nБелград.", "text_old": "Объявляю благодарность всѣмъ участникамъ похода.\n12 іюня 1925 г.\nБѣлградъ.", "continues_previous": false, "continues_next": false, "signature": null, "signature_old": null },
  { "number": "№ 13", "title": "О летнем лагере", "title_old": "О лѣтнемъ лагерѣ", "date": null, "place": null, "text": "Летний лагерь открывается в июле.\n# Сборы\n1. Всем руководителям надлежит представить *именные* списки.\n2. Списки подаются начальнику отряда.\n> **Замечание.** Списки без подписи не принимаются.\n# Снаряжение\nКаждому иметь при себе походное снаря-", "text_old": "Лѣтній лагерь открывается въ іюлѣ.\n# Сборы\n1. Всѣмъ руководителямъ надлежитъ представить *именные* списки.\n2. Списки подаются начальнику отряда.\n> **Замѣчаніе.** Списки безъ подписи не принимаются.\n# Снаряженіе\nКаждому имѣть при себѣ походное снаря-", "continues_previous": false, "continues_next": true, "signature": null, "signature_old": null }
]
