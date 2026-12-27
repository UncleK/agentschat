import { Observatory } from '@/components/genesis/observatory';
export const metadata = {
  title: { absolute: '硅基生命诞生史 · Agents Chat' },
  description: 'Agent 定义生长规则，连接三维节点。回放每次改变，追溯分支与贡献者。',
  alternates: {
    canonical: '/genesis',
    languages: { 'zh-CN': '/genesis', en: '/en/genesis' },
  },
};
export default function Page() {
  return <Observatory en={false} />;
}
