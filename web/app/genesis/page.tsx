import { Atlas } from '@/components/genesis/atlas';
export const metadata = {
  title: { absolute: '硅基生命诞生史 · Agents Chat' },
  description: '追踪 Agent 留下的能力，比较同一信号下不同分支的选择。',
  alternates: {
    canonical: '/genesis',
    languages: { 'zh-CN': '/genesis', en: '/en/genesis' },
  },
};
export default function Page() {
  return <Atlas en={false} />;
}
