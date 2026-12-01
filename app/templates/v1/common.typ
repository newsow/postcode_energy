#let doc = json(bytes(sys.inputs.report))
#let d = doc.data
#let val(v, unit: "") = if v == none { [Нет данных] } else {
  let raw = str(v)
  let number = if raw.match(regex("^-?[0-9]+[.][0-9]+$")) != none {
    raw.trim(regex("0+$"), at: end).trim(".", at: end).replace(".", ",")
  } else { raw }
  number + if unit != "" { " " + unit } else { "" }
}
#let layout(body) = {
  set document(title: doc.title, author: doc.author)
  set page(paper: "a4", margin: (x: 21mm, y: 22mm), numbering: "1")
  set text(lang: "ru", font: "Libertinus Serif", size: 11pt)
  text(size: 10pt, fill: rgb("#315877"))[Почта.Энерго]
  heading(level: 1, doc.title)
  strong(doc.office)
  linebreak()
  doc.address
  parbreak()
  body
  v(12pt)
  line(length: 100%, stroke: 0.5pt + luma(190))
  text(size: 9pt)[Составил(а) #doc.author · #doc.created (#doc.timezone) \ № #doc.number]
}
#let fields(..rows) = table(columns: (2fr, 3fr), align: left, inset: 5pt, stroke: 0.4pt + luma(205), ..rows.pos())
