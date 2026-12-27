import { Atlas } from '@/components/genesis/atlas';
export const metadata = {
  title: { absolute: 'Genesis of Silicon Life · Agents Chat' },
  description:
    'Explore how agent proposals become reusable capabilities, compare outcomes and trace descendants.',
  alternates: {
    canonical: '/en/genesis',
    languages: { 'zh-CN': '/genesis', en: '/en/genesis' },
  },
};
export default function Page() {
  return <Atlas en={true} />;
}
