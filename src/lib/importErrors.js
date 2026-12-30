/** Turn an import failure into something a person can act on. The technical
 *  error still goes to the console at the place that caught it. */
export function friendlyImportError(err, fileName) {
  const raw = `${err?.name || ''} ${err?.message || err || ''}`
  const file = `“${fileName}”`
  if (/no space|os error 28|quota/i.test(raw)) return `Couldn’t add ${file} — your disk is full.`
  if (/audio format/i.test(raw)) return `${file} isn’t an audio file Gnos can play. Try MP3, M4B or FLAC.`
  if (/no audio files/i.test(raw)) return 'None of those files are audio Gnos can play. Try MP3, M4B or FLAC.'
  if (/could not extract any text/i.test(raw)) return `Couldn’t find any text in ${file}.`
  if (/epub|OPF|central directory|zip|InvalidPDF|invalid pdf/i.test(raw)) return `Couldn’t open ${file} — the file looks damaged or isn’t a real book file.`
  if (/forbidden|permission|denied|not allowed|read-only|os error (1|13|30)\b|invoke/i.test(raw)) return `Couldn’t save ${file} to your archive folder. Check that the folder still exists and that Gnos can write to it.`
  return `Couldn’t add ${file}. Try again, or try another copy of the file.`
}
