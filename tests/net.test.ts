import { describe, expect, it } from 'vitest';
import { codeFromText, codeToLink } from '../src/net/P2P';

const CODE = 'SCA1:eyJ0eXBlIjoib2ZmZXIiLCJzZHAiOiJ2PTAgci4uLyArPT0iLCJpbnZpdGVJZCI6ImlfMXcifQ==';

describe('join links', () => {
  it('wraps a code in a link and reads it back', () => {
    const link = codeToLink(CODE, 'https://play.example/slotcar/');
    expect(link).toBe(`https://play.example/slotcar/#sca=${encodeURIComponent(CODE)}`);
    expect(codeFromText(link)).toBe(CODE);
  });

  it('reads a link pasted with a query string, prose or chat quoting around it', () => {
    const link = codeToLink(CODE, 'https://play.example');
    expect(codeFromText(`${link.split('#')[0]}?mobile=1#${link.split('#')[1]}`)).toBe(CODE);
    expect(codeFromText(`join me! ${link} see you on track`)).toBe(CODE);
    expect(codeFromText(`\n  ${link}  \n`)).toBe(CODE);
  });

  it('reads a bare fragment', () => {
    expect(codeFromText(`#sca=${encodeURIComponent(CODE)}`)).toBe(CODE);
  });

  it('passes raw codes through so existing flows keep working', () => {
    expect(codeFromText(`  ${CODE}  `)).toBe(CODE);
    expect(codeFromText('not a code at all')).toBe('not a code at all');
  });

  it('survives codes whose base64 contains + / = characters', () => {
    const tricky = 'SCA1:eyJzZHAiOiIrLyA9PSJ9';
    expect(codeFromText(codeToLink(tricky, 'https://x.dev'))).toBe(tricky);
  });
});

describe('room ids', () => {
  it('namespaces room codes on the shared PeerJS server', async () => {
    const { roomPeerId } = await import('../src/net/P2P');
    expect(roomPeerId('B82VDD')).toBe('slotcar-arena-room-B82VDD');
  });
});
