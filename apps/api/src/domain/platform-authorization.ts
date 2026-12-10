/** Global platform access is independent of school membership and school roles. */
export function isPlatformAdministrator(value: unknown): value is true {
  return value === true;
}
