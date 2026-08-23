'use client'

import { motion } from 'framer-motion'
import { AlertTriangle } from 'lucide-react'
import { Anomaly, formatBRL, CATEGORY_COLORS } from '@/lib/analytics'

export default function InsightsCard({ anomalies }: { anomalies: Anomaly[] }) {
  if (anomalies.length === 0) return null

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.4, duration: 0.6 }}
      className="p-6 rounded-2xl"
      style={{ background: 'rgba(245,158,11,0.06)', border: '1px solid rgba(245,158,11,0.25)' }}>

      <div className="flex items-center gap-3 mb-4">
        <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: 'rgba(245,158,11,0.15)' }}>
          <AlertTriangle size={16} style={{ color: '#f59e0b' }} />
        </div>
        <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: '#f59e0b', fontFamily: 'DM Sans' }}>
          Fora do padrão este mês
        </div>
      </div>

      <div className="space-y-2">
        {anomalies.slice(0, 5).map(a => (
          <div key={a.category} className="flex items-center justify-between text-sm" style={{ fontFamily: 'DM Sans' }}>
            <div className="flex items-center gap-2">
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: CATEGORY_COLORS[a.category] || '#6b7280' }} />
              <span style={{ color: '#f0e6ff' }}>{a.category}</span>
            </div>
            <span style={{ color: '#9b7db8' }}>
              {formatBRL(a.current)} <span style={{ opacity: 0.6 }}>(média {formatBRL(a.mean)})</span>
            </span>
          </div>
        ))}
      </div>
    </motion.div>
  )
}
