#let doc = json(bytes(sys.inputs.report))
#let d = doc.data
#let ink = rgb("#222b33")
#let muted = rgb("#52606b")
#let rule = rgb("#b7c1c8")
#let months = ("Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
  "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь")
#let period(iso) = months.at(int(iso.slice(5, 7)) - 1) + " " + iso.slice(0, 4)
#let date-ru(iso) = iso.split("-").rev().join(".")

#let val(v, unit: "") = {
  if v == none { return [Нет данных] }
  let raw = str(v)
  let parts = raw.trim("-", at: start).split(".")
  let whole = parts.first()
  let groups = range(whole.len(), 0, step: -3).map(i => whole.slice(calc.max(0, i - 3), i))
  let fraction = parts.at(1, default: "").trim("0", at: end)
  let sign = if raw.starts-with("-") { "−" } else { "" }
  let decimal = if fraction != "" { "," + fraction } else { "" }
  sign + groups.rev().join(" ") + decimal + (if unit != "" { " " + unit } else { "" })
}

#let layout(title, subtitle, body) = {
  set document(title: doc.title, author: doc.author)
  set page(paper: "a4", margin: (x: 20mm, top: 18mm, bottom: 20mm),
    footer: context text(size: 8pt, fill: muted)[Архивный № #doc.number #h(1fr) #counter(page).display("1 / 1", both: true)])
  set text(lang: "ru", font: "Libertinus Serif", size: 11pt, fill: ink)
  set par(leading: 0.6em, spacing: 0.65em)
  set heading(numbering: none)
  show heading.where(level: 2): it => block(above: 11pt, below: 4pt, sticky: true,
    text(size: 12pt, weight: "bold", it.body))
  text(size: 20pt, weight: "bold", title)
  parbreak()
  text(size: 13pt, subtitle)
  v(4pt)
  line(length: 100%, stroke: 0.7pt + muted)
  v(3pt)
  strong(doc.office)
  linebreak()
  text(fill: muted, doc.address)
  parbreak()
  body
  v(8pt)
  block(breakable: false)[#line(length: 100%, stroke: 0.45pt + rule) \
    #text(size: 9pt, fill: muted)[Составитель: #doc.author #h(1fr) #doc.created · #doc.timezone]]
}
#let fields(..rows) = table(columns: (2fr, 3fr), align: left, inset: (x: 4pt, y: 4pt),
  stroke: (x: none, y: 0.35pt + rule), ..rows.pos())
