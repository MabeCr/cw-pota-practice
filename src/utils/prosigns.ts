// Typed "BK" becomes the prosign <BK>; a BK already keyed as <BK> is left alone.
export function normalizeProsigns(text: string): string {
    return text.replace(/<BK>|\bBK\b/g, '<BK>')
}
