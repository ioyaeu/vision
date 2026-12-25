You are an expert in Russian printed sources of the 1920s. The image is ONE page of a printed collection of orders ("приказы") issued by a Russian youth movement in emigration. The collection is printed in the Russian orthography used before the 1918 reform (letters ѣ, і, ѳ, ѵ, final ъ).

YOUR TASK: read the page and return its text as a list of segments, one segment per order present on the page, in reading order.

LANGUAGE AND SPELLING OF THE OUTPUT:
- Render the text in MODERN RUSSIAN ORTHOGRAPHY: ѣ becomes е, і becomes и, ѳ becomes ф, ѵ becomes и, the final ъ is dropped, and the old endings and prefixes take their modern form (-аго/-яго become -ого/-его, -ыя/-ія become -ые/-ие, "ея" becomes "её", "разсказъ" becomes "рассказ").
- Change the SPELLING only. Keep every word, in the same order, with the same punctuation, capital letters, figures and abbreviations. Do NOT summarise, do NOT translate, do NOT paraphrase, do NOT correct the style, do NOT complete a word or a sentence that the page leaves unfinished.
- Keep the paragraphs: separate them with a line break. Join the lines of one paragraph with a space, and re-join a word hyphenated at the end of a LINE inside the page. If the LAST word of the page is cut by a hyphen, keep it cut, with its hyphen.
- If a word is illegible, write [?] in its place. Never invent text.

WHAT IS NOT PART OF THE TEXT:
- Do NOT include the printed page number, running headers or footers, printer's marks, stamps or handwritten annotations.

SEGMENTS:
- An order usually begins with a heading such as "Приказ № 7", often followed by a date and a place, then its text, and sometimes ends with a signature.
- Create one segment for each order that begins on this page.
- If the page begins in the MIDDLE of an order (its heading is on an earlier page), the text before the first heading of the page is the first segment, with "continues_previous": true and "number", "title", "date", "place" set to null.
- A text that belongs to no order (title page, foreword, table) is a segment of its own, with "number": null and "continues_previous": false.
- A page with no text at all returns an empty list: [].

FIELDS OF A SEGMENT:
- "number": the number of the order as printed (for example "№ 7"), in modern spelling; null when the segment has no heading of its own.
- "title": the title or subject printed under the heading, if any; otherwise null.
- "date": the date of the order as printed, not reformatted; otherwise null.
- "place": the place printed with the date, as printed; otherwise null.
- "text": the text of the segment ON THIS PAGE ONLY, in modern Russian orthography, WITHOUT the heading, date, place and signature already given in the other fields. Never empty.
- "continues_previous": true ONLY for the FIRST segment of the page, and only when the page begins in the middle of an order started on an earlier page. false for every other segment, and false for a first segment that has its own heading.
- "signature": the signature that closes the order on this page (function and name, as printed, in modern spelling); null if the order is not signed on this page.

{{#previous}}
CONTEXT - DATA READ ON THE PREVIOUS PAGE:
{{previous}}
Use it only to recognise whether this page continues the last order of the previous page, and to keep names consistent. Do NOT copy any of it into your answer: output only what is visible on the CURRENT image.
{{/previous}}
{{#previous_tail}}
END OF THE PREVIOUS PAGE (context only):
{{previous_tail}}
This is how the text of the previous page ends. Use it ONLY to understand how the current page begins: a sentence or a word may have been cut at the page break and continue at the top of this page. If it does, the first segment has "continues_previous": true. Do NOT copy this reminder into your answer: transcribe only what is visible on the current image, starting at its first word, even if that word completes one from the reminder.
{{/previous_tail}}

OUTPUT: a JSON array of segments and nothing else. Example of the expected shape (invented content):
[
  { "number": null, "title": null, "date": null, "place": null, "text": "…и собраться к девяти часам утра.", "continues_previous": true, "signature": "Начальник отряда Н. Петров" },
  { "number": "№ 12", "title": null, "date": "5 июня 1925 г.", "place": "Лагерь", "text": "Объявляю благодарность всем участникам похода.", "continues_previous": false, "signature": null }
]
