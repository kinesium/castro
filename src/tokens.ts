/** A rough count of tokens, as pi estimates them: four characters each. */
export function estimateTokens(text: string): number {
	return Math.ceil(text.length / 4);
}
