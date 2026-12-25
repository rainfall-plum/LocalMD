import { randomUUID, timingSafeEqual } from 'node:crypto'

// A continuation can only show the already-selected window visually; it
// never grants keyboard foreground, a different path, or another shell launch.
export class ExplorerPresentation {
  private token = randomUUID()
  private asked = false
  private write?: (permit: boolean) => void
  private timer?: ReturnType<typeof setTimeout>
  private whenAsked!: (value: {confirm: string}) => void
  readonly challenge = new Promise<{confirm: string}>(resolve => { this.whenAsked = resolve })
  constructor(private ownerSession: string, private started: number) {}
  request(write: (permit: boolean) => void) {
    if (this.asked || !this.fresh()) { write(false); return }
    this.asked = true
    this.write = write
    // A tab can close without replying. Release the helper promptly, not at its process timeout.
    this.timer=setTimeout(()=>{if(this.write){this.write=undefined;write(false)}},700)
    this.timer.unref()
    this.whenAsked({confirm: this.token})
  }
  private fresh() { const age = Date.now() - this.started; return age >= 0 && age <= 5000 }
  answer(session: string, token: string, allow: boolean) {
    const left = Buffer.from(token), right = Buffer.from(this.token)
    if (!this.write || !session || session !== this.ownerSession || left.length !== right.length || !timingSafeEqual(left, right)) return false
    const write = this.write
    clearTimeout(this.timer)
    this.write = undefined
    write(allow && this.fresh())
    return true
  }
}
