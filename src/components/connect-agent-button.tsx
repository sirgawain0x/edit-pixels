import { useId, useState } from 'react'
import { Trigger as DialogTrigger } from '@radix-ui/react-dialog'
import { Copy, ExternalLink, Plug } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { cn } from '@/shared/ui/cn'

const PIXELS_MCP_URL = 'https://mcp.creativeplatform.xyz/mcp'
const CLAUDE_SETUP_URL =
  'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp'

interface ConnectAgentButtonProps {
  size?: 'lg' | 'icon'
  className?: string
  labelClassName?: string
  tooltipSide?: 'bottom' | 'left'
}

export function ConnectAgentButton({
  size = 'lg',
  className,
  labelClassName,
  tooltipSide = 'bottom',
}: ConnectAgentButtonProps) {
  const { t } = useTranslation()
  const title = t('projects.connectAgent.title')
  const inputId = useId()
  const [copyStatus, setCopyStatus] = useState<'copied' | 'copyFailed' | null>(null)

  async function copyUrl() {
    try {
      await navigator.clipboard.writeText(PIXELS_MCP_URL)
      setCopyStatus('copied')
    } catch {
      setCopyStatus('copyFailed')
    }
  }

  return (
    <Dialog onOpenChange={() => setCopyStatus(null)}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size={size}
          className={cn('shrink-0 gap-2', className)}
          data-tooltip={size === 'icon' || labelClassName ? title : undefined}
          data-tooltip-side={tooltipSide}
        >
          <Plug className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className={size === 'icon' ? 'sr-only' : labelClassName}>{title}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] overflow-y-auto rounded-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t('projects.connectAgent.description')}</DialogDescription>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">{t('projects.connectAgent.setup')}</p>
        <div className="grid gap-2">
          <label htmlFor={inputId} className="text-sm font-medium">
            {t('projects.connectAgent.serverUrl')}
          </label>
          <div className="flex flex-wrap gap-2">
            <Input
              id={inputId}
              value={PIXELS_MCP_URL}
              readOnly
              onFocus={(event) => event.currentTarget.select()}
              className="min-w-0 basis-52 flex-1"
            />
            <Button type="button" variant="outline" onClick={() => void copyUrl()}>
              <Copy className="h-4 w-4" aria-hidden="true" />
              {t('projects.connectAgent.copy')}
            </Button>
          </div>
          <p role="status" className="min-h-5 text-sm text-muted-foreground">
            {copyStatus ? t(`projects.connectAgent.${copyStatus}`) : ''}
          </p>
        </div>
        <a
          href={CLAUDE_SETUP_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex w-fit items-center gap-1.5 text-sm font-medium text-primary hover:underline"
        >
          {t('projects.connectAgent.claudeSetup')}
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      </DialogContent>
    </Dialog>
  )
}
