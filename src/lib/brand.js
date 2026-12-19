// Logos for the printed sheets, one per template.
//
// Embedded as data URIs rather than fetched. The app is used on poor
// signal and the sheets are made on the phone, so a masthead that
// depends on a network round trip is a masthead that is sometimes
// missing -- and a statement that prints differently depending on the
// signal is worse than one with no logo at all.
//
// To add one: export it here as a data URI and name it in THEMES in
// pdfSheet.js. Nothing else changes.
//
// PNG with a TRANSPARENT background, drawn to sit on the masthead's
// own colour. Roughly 3:1 or squarer, at least 240px on the long edge
// so it stays crisp in print. An all-white or very light mark, since
// the band behind it is dark.
//
// null is a real answer: the masthead then prints the business name as
// its wordmark, which is what hytekhub.com itself does.
export const LOGOS = {
  havilah: null,
  hytek: null,      // awaiting the file from Chris, 19 December 2026
}
