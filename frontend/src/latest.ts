// 画面を切り替えた後に古い応答やエラーを反映しない。
export class Latest {
  private version = 0;

  cancel() {
    this.version++;
  }

  async load<T>(read: () => Promise<T>, apply: (value: T) => void) {
    const version = ++this.version;
    try {
      const result = await read();
      if (version === this.version) apply(result);
    } catch (error) {
      if (version === this.version) throw error;
    }
  }
}
