export class PaddleHwrProvider {
  constructor() {
    this.providerName = "paddle";
  }

  getName() {
    return this.providerName;
  }

  async recognize(handwrittenData) {
    return {
      recognizedText: typeof handwrittenData === "string" ? handwrittenData : "",
      confidenceScore: 0.92,
      provider: "paddle",
    };
  }
}

export default PaddleHwrProvider;
