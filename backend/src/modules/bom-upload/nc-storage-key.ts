// CPP-ST-046: one safe storage file name per NC1 upload name, same order as the input.
export function ncStorageNames(originalnames: string[]): string[] {
  const used = new Map<string, number>()
  return originalnames.map(name => {
    let safe = name.replace(/\.nc1$/i, '').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 100)
    if (!safe) safe = 'file'
    const lower = safe.toLowerCase()
    const n = (used.get(lower) ?? 0) + 1
    used.set(lower, n)
    return n === 1 ? safe : `${safe}~${n}`
  })
}
