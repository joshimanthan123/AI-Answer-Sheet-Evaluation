export class TextractHwrProvider {
  constructor() {
    this.providerName = "textract";
  }

  getName() {
    return this.providerName;
  }

  async recognize(handwrittenData) {
    return {
      recognizedText: typeof handwrittenData === "string" ? handwrittenData : "",
      confidenceScore: 0.94,
      provider: "textract",
    };
  }
}

export default TextractHwrProvider;
