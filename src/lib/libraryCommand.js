import useAppStore from '@/store/useAppStore'

/** Run a library command (e.g. 'import-books') from anywhere. Imports need the
 *  library view mounted, so switch there first and then hand off. */
export function runLibraryCommand(cmd) {
  const s = useAppStore.getState()
  if (s.view !== 'library') s.navigate({ view: 'library', activeLibTab: 'library' })
  setTimeout(() => window.dispatchEvent(new CustomEvent('gnos:lib-cmd', { detail: { cmd } })), 120)
}
