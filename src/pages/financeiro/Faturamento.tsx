import { useState } from 'react'
import { useDb } from '@/hooks/useDb'
import { formatCurrency, formatDate } from '@/lib/utils'
import { useClinic } from '@/lib/clinicConfig'
import { printPDF, formatCurrencyPDF, formatDatePDF, printReceipt } from '@/lib/pdf'
import type { Invoice, Patient, Income, InvoiceItem, Contract, BankAccount, BankTransaction } from '@/lib/types'

import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select } from '@/components/ui/select'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table'
import { Dialog, DialogHeader, DialogTitle, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { Plus, Trash2, Printer, CheckCircle2, Loader2, FileText, Search, Receipt, Layers, Calendar, Pencil, ArrowUp, ArrowDown, Ban, Percent } from 'lucide-react'

const emptyItem: InvoiceItem = { description: '', quantity: 1, price: 0 }

const FINE_RATE = 0.02
const MONTHLY_INTEREST_RATE = 0.01

function calculateLateFee(valorBase: number, vencimento: string, dataAtualizacao: string) {
  const base = Number(valorBase) || 0
  const dueDate = new Date(`${vencimento}T00:00:00`)
  const updateDate = new Date(`${dataAtualizacao}T00:00:00`)
  const diffMs = updateDate.getTime() - dueDate.getTime()
  const diasAtraso = Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)))
  const multa = diasAtraso > 0 ? base * FINE_RATE : 0
  const juros = diasAtraso > 0 ? base * MONTHLY_INTEREST_RATE * (diasAtraso / 30) : 0
  const valorAtualizado = Number((base + multa + juros).toFixed(2))

  return {
    diasAtraso,
    multa: Number(multa.toFixed(2)),
    juros: Number(juros.toFixed(2)),
    valorAtualizado
  }
}

export default function Faturamento() {
  const { data: invoices, loading: loadingInvoices, insert: insertInvoice, update: updateInvoice } = useDb<Invoice>('invoices')
  const { data: patients, loading: loadingPatients } = useDb<Patient>('patients')
  const { data: contracts, loading: loadingContracts } = useDb<Contract>('contracts')
  const { data: incomes, insert: insertIncome, update: updateIncome } = useDb<Income>('incomes')
  const { data: bankAccounts } = useDb<BankAccount>('bank_accounts')
  const { insert: insertBankTransaction, update: updateBankTransaction, remove: removeBankTransaction } = useDb<BankTransaction>('bank_transactions')
  const [clinic] = useClinic()

  const getPayerOptions = (inv: Invoice) => {
    const p = patients.find(px => px.id === inv.patient_id)
    if (!p) return []
    const options = [
      { name: p.nome, phone: p.telefone_responsavel || '', document: p.cpf || '', type: 'Paciente' },
      { name: p.responsavel, phone: p.telefone_responsavel || '', document: p.resp_cpf || '', type: 'Responsável (Principal)' }
    ]
    if (p.outros_responsaveis) {
      p.outros_responsaveis.forEach(r => {
        options.push({ name: r.nome, phone: r.telefone || '', document: r.cpf || '', type: `Responsável (${r.nome})` })
      })
    }
    return options.filter(o => o.name)
  }

  const sendWhatsAppReceipt = (inv: Invoice, valor: number, payer: string, phone: string) => {
    let finalPhone = phone;
    let finalPayer = payer;

    if (!finalPhone) {
      const p = patients.find(px => px.id === inv.patient_id)
      if (p) {
        finalPhone = p.telefone_responsavel || '';
        finalPayer = finalPayer || p.responsavel || p.nome;
      }
    }

    const userInputPhone = window.prompt("Confirme ou digite o número do WhatsApp (com DDD):", finalPhone);
    if (userInputPhone === null) return; // Usuário cancelou
    finalPhone = userInputPhone;

    const date = new Date().toLocaleDateString('pt-BR')
    const message = `Olá! Confirmamos o recebimento de ${formatCurrency(valor)} referente a ${inv.items?.[0]?.description || 'Serviços Assistenciais'}, pago por ${finalPayer} em ${date}. Obrigado! - ${clinic.nome_fantasia || clinic.razao_social}`
    const encoded = encodeURIComponent(message)
    const cleanPhone = finalPhone.replace(/\D/g, '')
    if (!cleanPhone || cleanPhone.length < 10) {
      alert("Número de telefone inválido ou não informado.")
      return
    }
    window.open(`https://wa.me/55${cleanPhone}?text=${encoded}`, '_blank')
  }

  const [dialogOpen, setDialogOpen] = useState(false)
  const [batchDialogOpen, setBatchDialogOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [monthFilter, setMonthFilter] = useState<'all' | 'current' | 'previous'>('all')
  const [statusFilter, setStatusFilter] = useState<'all' | Invoice['status']>('all')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [batchForm, setBatchForm] = useState({
    date_issued: new Date().toISOString().slice(0, 10),
    due_date: '',
    description: 'Mensalidade Assistencial'
  })

  // Set default due_date to day 10 of next month
  useState(() => {
    const nextMonth = new Date()
    nextMonth.setMonth(nextMonth.getMonth() + 1)
    nextMonth.setDate(10)
    setBatchForm(f => ({ ...f, due_date: nextMonth.toISOString().slice(0, 10) }))
  })

  const [form, setForm] = useState<Partial<Invoice>>({
    client_name: '',
    client_document: '',
    date_issued: new Date().toISOString().slice(0, 10),
    due_date: '2026-05-07',
    total_amount: 0,
    items: [{ ...emptyItem }]
  })

  const [printMonth, setPrintMonth] = useState(() => {
    const now = new Date()
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  })
  const monthlyInvoices = invoices.filter(inv => printMonth && inv.due_date?.slice(0, 7) === printMonth)
    .sort((a, b) => a.due_date.localeCompare(b.due_date))

  const filtered = invoices.filter(inv => {
    const matchesSearch = (inv.client_name || '').toLowerCase().includes(search.toLowerCase()) ||
                          inv.id.includes(search);
    
    let matchesMonth = true;
    if (monthFilter !== 'all') {
      const invDate = new Date(inv.due_date);
      // Forçamos o fuso horário local, pois new Date('YYYY-MM-DD') cai em UTC, o que pode dar dia anterior
      const localInvDate = new Date(invDate.getTime() + invDate.getTimezoneOffset() * 60000);
      const now = new Date();
      if (monthFilter === 'current') {
        matchesMonth = localInvDate.getMonth() === now.getMonth() && localInvDate.getFullYear() === now.getFullYear();
      } else if (monthFilter === 'previous') {
        const prevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        matchesMonth = localInvDate.getMonth() === prevMonth.getMonth() && localInvDate.getFullYear() === prevMonth.getFullYear();
      }
    }
    const matchesStatus = statusFilter === 'all' || inv.status === statusFilter;

    return matchesSearch && matchesMonth && matchesStatus;
  }).sort((a, b) => {
    return sortDir === 'asc' 
      ? a.due_date.localeCompare(b.due_date)
      : b.due_date.localeCompare(a.due_date)
  })

  const handleAddItem = () => {
    setForm(f => ({ ...f, items: [...(f.items || []), { ...emptyItem }] }))
  }

  const handleRemoveItem = (index: number) => {
    const newItems = [...(form.items || [])]
    newItems.splice(index, 1)
    setForm(f => ({ ...f, items: newItems }))
    calculateTotal(newItems)
  }

  const handleItemChange = (index: number, field: keyof InvoiceItem, value: string | number) => {
    const newItems = [...(form.items || [])]
    newItems[index] = { ...newItems[index], [field]: value }
    setForm(f => ({ ...f, items: newItems }))
    calculateTotal(newItems)
  }

  const calculateTotal = (items: InvoiceItem[]) => {
    const total = items.reduce((sum, item) => sum + (item.quantity * item.price), 0)
    setForm(f => ({ ...f, total_amount: total }))
  }

  const selectPatient = (p: Patient) => {
    setForm(f => ({
      ...f,
      patient_id: p.id,
      client_name: p.nome,
      client_document: p.cpf
    }))
  }

  async function handleGenerateBatch() {
    // Melhorando a checagem de status e valor para garantir que contratos sejam encontrados
    const activeContracts = contracts.filter(c => {
      const status = (c.status || '').toLowerCase();
      const val = Number(c.valor || 0);
      const patientId = c.pacienteId || (c as any).paciente_id;
      return status === 'ativo' && val > 0 && patients.some(p => p.id === patientId && p.status === 'ativo');
    });

    if (activeContracts.length === 0) {
      alert('Nenhum contrato ativo com valor maior que 0 encontrado para gerar faturas.');
      return
    }

    if (!batchForm.date_issued || !batchForm.due_date || !batchForm.description) {
      alert('Preencha os campos para geração em lote.')
      return
    }

    if (!confirm(`Deseja gerar ${activeContracts.length} faturas a partir dos contratos ativos?`)) return

    try {
      let count = 0
      let errors = 0
      for (const contract of activeContracts) {
        const patientId = contract.pacienteId || (contract as any).paciente_id
        const patient = patients.find(p => p.id === patientId)
        
        if (!patient) {
          console.warn('Paciente não encontrado para o contrato:', contract);
          errors++;
          continue;
        }

        const valor = Number(contract.valor) || 0;

        // 1. Criar a Income (Conta a Receber)
        const income = await insertIncome({
          descricao: `${batchForm.description}: ${patient.nome}`,
          categoria: 'Mensalidade/Serviços',
          valor: valor,
          vencimento: batchForm.due_date,
          status: 'pendente'
        })

        // 2. Criar a Invoice vinculada à Income
        await insertInvoice({
          patient_id: patient.id,
          client_name: patient.nome,
          client_document: patient.cpf || patient.resp_cpf || '',
          date_issued: batchForm.date_issued,
          due_date: batchForm.due_date,
          total_amount: valor,
          items: [{ description: batchForm.description, quantity: 1, price: valor }],
          income_id: income.id,
          status: 'pendente'
        } as any)
        
        count++
      }

      setBatchDialogOpen(false)
      if (errors > 0 && count === 0) {
         alert(`Nenhuma fatura foi gerada, pois os ${errors} contratos encontrados não possuem pacientes válidos vinculados.`);
      } else if (errors > 0) {
         alert(`${count} faturas foram geradas. Houve erro em ${errors} contratos (paciente não encontrado).`);
      } else {
         alert(`${count} faturas foram geradas e lançadas no financeiro com sucesso!`)
      }
    } catch (error) {
      console.error(error)
      alert('Erro ao gerar faturas em lote.')
    }
  }

  const [payDialogOpen, setPayDialogOpen] = useState(false)
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0, 10))
  const [selectedBankId, setSelectedBankId] = useState('')
  const [paidBy, setPaidBy] = useState({ name: '', phone: '', document: '' })
  const [invoiceToPay, setInvoiceToPay] = useState<Invoice | null>(null)
  const [payAmount, setPayAmount] = useState<number | string>('')
  const [lateFeeDialogOpen, setLateFeeDialogOpen] = useState(false)
  const [invoiceToUpdate, setInvoiceToUpdate] = useState<Invoice | null>(null)
  const [lateFeeForm, setLateFeeForm] = useState({
    valorBase: 0,
    dataAtualizacao: new Date().toISOString().slice(0, 10)
  })

  function openPayDialog(inv: Invoice) {
    setInvoiceToPay(inv)
    setPayDate(new Date().toISOString().slice(0, 10))
    setSelectedBankId(inv.bank_account_id || '')
    const payer = getPayerOptions(inv)[0] || { name: '', phone: '', document: '' }
    setPaidBy({ name: inv.paid_by || payer.name, phone: inv.paid_by_phone || payer.phone, document: inv.paid_by_document || (payer as any).document })
    const remaining = inv.total_amount - (inv.valor_pago || 0)
    setPayAmount(remaining > 0 ? remaining : inv.total_amount)
    setPayDialogOpen(true)
  }

  function openEditPayDialog(inv: Invoice) {
    setInvoiceToPay(inv)
    setPayDate(inv.payment_date || new Date().toISOString().slice(0, 10))
    setSelectedBankId(inv.bank_account_id || '')
    setPayDialogOpen(true)
  }

  function openLateFeeDialog(inv: Invoice) {
    setInvoiceToUpdate(inv)
    setLateFeeForm({
      valorBase: inv.total_amount,
      dataAtualizacao: new Date().toISOString().slice(0, 10)
    })
    setLateFeeDialogOpen(true)
  }

  const lateFeePreview = invoiceToUpdate
    ? calculateLateFee(lateFeeForm.valorBase, invoiceToUpdate.due_date, lateFeeForm.dataAtualizacao)
    : null

  async function handleApplyLateFee() {
    if (!invoiceToUpdate || !lateFeePreview) return
    if (lateFeePreview.diasAtraso <= 0) {
      alert('Esta fatura ainda não está em atraso na data informada.')
      return
    }

    try {
      const currentTotal = invoiceToUpdate.total_amount || lateFeeForm.valorBase || 1
      await updateInvoice(invoiceToUpdate.id, {
        total_amount: lateFeePreview.valorAtualizado,
        items: (invoiceToUpdate.items || []).map(item => ({
          ...item,
          price: Number(((item.price / currentTotal) * lateFeePreview.valorAtualizado).toFixed(2))
        }))
      })

      if (invoiceToUpdate.income_id) {
        const linkedIncome = incomes.find(inc => inc.id === invoiceToUpdate.income_id)
        await updateIncome(invoiceToUpdate.income_id, {
          ...(linkedIncome || {}),
          valor: lateFeePreview.valorAtualizado
        } as any)
      }

      setLateFeeDialogOpen(false)
      alert('Valor da fatura atualizado com multa e juros.')
    } catch (error: any) {
      console.error('Erro ao aplicar multa e juros:', error)
      alert(`Erro ao aplicar multa e juros: ${error.message || 'Erro desconhecido'}`)
    }
  }

  async function handleMarkPaid() {
    if (!invoiceToPay) return
    try {
      let btId = invoiceToPay.bank_transaction_id

      const amountToPay = Number(payAmount) || invoiceToPay.total_amount
      
      // 3. Criar ou Atualizar Transação Bancária
      if (selectedBankId) {
        const linkedIncome = incomes.find(inc => inc.id === invoiceToPay.income_id)
        const btData = {
          data: payDate,
          descricao: `Recebimento Fatura: ${invoiceToPay.client_name}`,
          valor: amountToPay,
          tipo: 'credito' as const,
          origem: 'manual' as const,
          bank_account_id: selectedBankId,
          categoria: linkedIncome?.categoria || 'Mensalidade/Serviços',
          category_id: linkedIncome?.category_id || null
        }

        // Se for pagamento parcial, não sobrescrevemos a transação antiga, criamos uma nova
        if (btId && invoiceToPay.status !== 'parcial') {
          await updateBankTransaction(btId, btData)
        } else {
          const bt = await insertBankTransaction(btData as any)
          btId = bt.id
        }
      }

      let accumulated = (invoiceToPay.valor_pago || 0) + amountToPay
      let isFullyPaid = accumulated >= invoiceToPay.total_amount
      let newStatus = isFullyPaid ? 'pago' : 'parcial'

      // 1. Atualizar Invoice com todos os dados do pagamento
      const updatedInv = {
        ...invoiceToPay,
        status: newStatus as const,
        payment_date: payDate,
        bank_account_id: selectedBankId || null,
        bank_transaction_id: btId || null,
        paid_by: paidBy.name,
        paid_by_phone: paidBy.phone,
        paid_by_document: paidBy.document,
        valor_pago: accumulated
      }

      await updateInvoice(invoiceToPay.id, updatedInv)

      // 2. Se houver income_id, atualizar Income
      if (invoiceToPay.income_id) {
        await updateIncome(invoiceToPay.income_id, { 
          status: newStatus === 'pago' ? 'recebido' : 'parcial',
          payment_date: payDate,
          bank_account_id: selectedBankId || null,
          bank_transaction_id: btId || null,
          paid_by: paidBy.name,
          paid_by_phone: paidBy.phone,
          paid_by_document: paidBy.document,
          valor_pago: accumulated
        })
      }

      setPayDialogOpen(false)
      
      if (confirm('Pagamento registrado! Deseja enviar o recibo via WhatsApp?')) {
        sendWhatsAppReceipt(updatedInv, amountToPay, updatedInv.paid_by || '', updatedInv.paid_by_phone || '')
      }
    } catch (error) {
       console.error(error)
       alert('Erro ao atualizar faturamento.')
    }
  }

  async function handleCancelPayment(inv: Invoice) {
    if (!confirm('Tem certeza que deseja cancelar o pagamento desta fatura? O status voltará para pendente e a transação bancária vinculada será excluída.')) return

    try {
      if (inv.bank_transaction_id) {
        await removeBankTransaction(inv.bank_transaction_id)
      }

      const updatedInv = {
        ...inv,
        status: 'pendente' as const,
        payment_date: null,
        bank_account_id: null,
        bank_transaction_id: null,
        paid_by: null,
        paid_by_phone: null,
        paid_by_document: null,
        valor_pago: 0
      }
      await updateInvoice(inv.id, updatedInv)

      if (inv.income_id) {
        await updateIncome(inv.income_id, {
          status: 'pendente',
          payment_date: null,
          bank_account_id: null,
          bank_transaction_id: null,
          paid_by: null,
          paid_by_phone: null,
          paid_by_document: null,
          valor_pago: 0
        })
      }

      alert('Pagamento cancelado com sucesso!')
    } catch (error) {
      console.error(error)
      alert('Erro ao cancelar o pagamento.')
    }
  }

  async function handleGenerate() {
    if (!form.client_name || !form.total_amount || (form.items?.length === 0)) {
      alert('Preencha os dados básicos e ao menos um item.')
      return
    }

    try {
      const sanitizedForm = {
        ...form,
        date_issued: form.date_issued || null,
        due_date: form.due_date || null
      }

      // 1. Criar a Income (Conta a Receber)
      const income = await insertIncome({
        descricao: `Fatura: ${sanitizedForm.client_name}`,
        categoria: 'Mensalidade/Serviços',
        valor: sanitizedForm.total_amount!,
        vencimento: sanitizedForm.due_date!,
        status: 'pendente'
      })

      // 2. Criar a Invoice vinculada à Income
      await insertInvoice({
        ...sanitizedForm,
        income_id: income.id,
        status: 'pendente'
      } as any)

      setDialogOpen(false)
      alert('Faturamento gerado e lançado no Contas a Receber!')
    } catch (error) {
      console.error(error)
      alert('Erro ao gerar faturamento.')
    }
  }

  function handlePrintReceipt(inv: Invoice) {
    const patient = patients.find(p => p.id === inv.patient_id)
    printReceipt(inv, patient, clinic)
  }

  const [detailsOpen, setDetailsOpen] = useState(false)
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null)

  function invoiceDocument(inv: Invoice) {
    const safeItems = inv.items || []
    const patient = patients.find(p => p.id === inv.patient_id)
    const itemsHtml = safeItems.map(item => `
      <tr>
        <td>${item.description}</td>
        <td>${item.quantity}</td>
        <td class="text-right">${formatCurrencyPDF(item.price)}</td>
        <td class="text-right">${formatCurrencyPDF(item.quantity * item.price)}</td>
      </tr>
    `).join('')

    return { title: `FATURA #${inv.id.slice(0, 8).toUpperCase()}`, bodyHtml: `
      <h2 style="text-align:center; text-transform:uppercase; margin-bottom: 20px;">Fatura de Prestação de Serviços</h2>
      <div style="display:flex; justify-content:space-between; margin-bottom: 20px;">
        <div>
          <h3 style="margin-top:0">Dados do Cliente</h3>
          <p><strong>Paciente:</strong> ${inv.client_name}</p>
          <p><strong>CPF Paciente:</strong> ${patient?.cpf || inv.client_document || '—'}</p>
          ${patient?.responsavel ? `<p><strong>Responsável:</strong> ${patient.responsavel}</p>` : ''}
          ${patient?.resp_cpf ? `<p><strong>CPF Responsável:</strong> ${patient.resp_cpf}</p>` : ''}
        </div>
        <div style="text-align:right">
          <h3 style="margin-top:0">Informações da Fatura</h3>
          <p><strong>Data de Emissão:</strong> ${formatDatePDF(inv.date_issued)}</p>
          <p><strong>Vencimento:</strong> <span class="${new Date(inv.due_date) < new Date() && inv.status !== 'pago' ? 'text-red' : ''}">${formatDatePDF(inv.due_date)}</span></p>
          ${inv.status === 'pago' && inv.payment_date ? `<p><strong>Data de Pagamento:</strong> ${formatDatePDF(inv.payment_date)}</p>` : ''}
          <p><strong>Status:</strong> ${inv.status.toUpperCase()}</p>
        </div>
      </div>

      <table>
        <thead>
          <tr>
            <th>Descrição</th>
            <th>Qtd</th>
            <th class="text-right">Vlr Unit</th>
            <th class="text-right">Subtotal</th>
          </tr>
        </thead>
        <tbody>
          ${itemsHtml}
        </tbody>
      </table>

      <div style="text-align:right; margin-top:20px;">
        <p style="font-size:18px"><strong>Total da Fatura: ${formatCurrencyPDF(inv.total_amount)}</strong></p>
      </div>

      <div class="divider"></div>
      <div class="section">
        <h3>Instruções de Pagamento</h3>
        <p>Por favor, realize o pagamento até a data de vencimento informada.</p>
        <p>Em caso de dúvidas, entre em contato com nosso financeiro.</p>
      </div>
      
      <div class="signature">
        <div class="signature-line">
          <hr/>
          <p>Financeiro</p>
        </div>
        <div class="signature-line">
          <hr/>
          <p>Cliente / Responsável</p>
        </div>
      </div>
    ` }
  }

  function handleOpenDetails(inv: Invoice) {
    setSelectedInvoice(inv)
    setDetailsOpen(true)
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Faturamento</h1>
          <p className="text-muted-foreground">Gerencie faturas e gere lançamentos automáticos no financeiro</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-sm">Mês de vencimento
            <Input type="month" value={printMonth} onChange={e => setPrintMonth(e.target.value)} />
          </label>
          <Button variant="outline" disabled={!monthlyInvoices.length} onClick={() =>
            printPDF(`Faturas — ${printMonth}`, '', clinic, { documents: monthlyInvoices.map(invoiceDocument) })
          }><Printer className="h-4 w-4" /> Imprimir faturas do mês ({monthlyInvoices.length})</Button>
          <Button variant="outline" onClick={() => setBatchDialogOpen(true)} className="gap-2">
            <Layers className="h-4 w-4" /> Gerar via Contratos
          </Button>
          <Button onClick={() => {
            setForm({
              client_name: '',
              client_document: '',
              date_issued: new Date().toISOString().slice(0, 10),
              due_date: '2026-05-07',
              total_amount: 0,
              items: [{ ...emptyItem }]
            });
            setDialogOpen(true);
          }} className="gap-2">
            <Plus className="h-4 w-4" /> Novo Faturamento
          </Button>
        </div>
      </div>

      <Card className="p-6">
        <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 mb-4">
          <div className="flex items-center gap-2 flex-1 w-full max-w-md">
            <Search className="h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Buscar por cliente ou ID da fatura..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="w-full"
            />
          </div>
          <Select 
            value={monthFilter} 
            onChange={e => setMonthFilter(e.target.value as 'all' | 'current' | 'previous')}
            className="w-full sm:w-48"
          >
            <option value="all">Todos os meses</option>
            <option value="current">Mês atual</option>
            <option value="previous">Mês anterior</option>
          </Select>
          <Select
            value={statusFilter}
            onChange={e => setStatusFilter(e.target.value as 'all' | Invoice['status'])}
            className="w-full sm:w-48"
            aria-label="Filtrar por status"
          >
            <option value="all">Todos os status</option>
            <option value="pendente">Pendente</option>
            <option value="parcial">Parcial</option>
            <option value="pago">Pago</option>
            <option value="cancelado">Cancelado</option>
          </Select>
        </div>

        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Fatura #</TableHead>
              <TableHead>Cliente</TableHead>
              <TableHead>Emissão</TableHead>
              <TableHead 
                className="cursor-pointer hover:text-primary transition-colors select-none"
                onClick={() => setSortDir(sortDir === 'asc' ? 'desc' : 'asc')}
              >
                <div className="flex items-center gap-1">
                  Vencimento
                  {sortDir === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}
                </div>
              </TableHead>
              <TableHead>Pagamento</TableHead>
              <TableHead>Total</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Ações</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loadingInvoices ? (
              <TableRow><TableCell colSpan={7} className="text-center py-8"><Loader2 className="h-6 w-6 animate-spin mx-auto" /></TableCell></TableRow>
            ) : filtered.length === 0 ? (
              <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">Nenhuma fatura encontrada</TableCell></TableRow>
            ) : (
              filtered.map(inv => {
                const patient = patients.find(p => p.id === inv.patient_id)
                return (
                <TableRow key={inv.id}>
                  <TableCell className="font-mono text-xs">{inv.id.slice(0, 8).toUpperCase()}</TableCell>
                  <TableCell className="font-medium">
                    <div>{inv.client_name}</div>
                    {patient?.responsavel && (
                      <div className="text-[10px] text-muted-foreground font-normal">
                        Resp: {patient.responsavel}
                      </div>
                    )}
                  </TableCell>
                  <TableCell>{formatDate(inv.date_issued)}</TableCell>
                  <TableCell>{formatDate(inv.due_date)}</TableCell>
                  <TableCell>{inv.payment_date ? formatDate(inv.payment_date) : '—'}</TableCell>
                  <TableCell className="font-semibold">{formatCurrency(inv.total_amount)}</TableCell>
                  <TableCell>
                    <Badge variant={inv.status === 'pago' ? 'success' : inv.status === 'pendente' ? 'warning' : inv.status === 'parcial' ? 'default' : 'destructive'}>
                      {inv.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      <Button variant="ghost" size="icon" onClick={() => { const doc = invoiceDocument(inv); printPDF(doc.title, doc.bodyHtml, clinic) }} title="Imprimir Fatura">
                        <Printer className="h-4 w-4" />
                      </Button>
                       {inv.status === 'pago' || inv.status === 'parcial' ? (
                        <>
                          <Button variant="ghost" size="icon" onClick={() => handlePrintReceipt(inv)} title="Imprimir Recibo" className="text-blue-600">
                            <Receipt className="h-4 w-4" />
                          </Button>
                          <Button variant="ghost" size="icon" onClick={() => sendWhatsAppReceipt(inv, inv.valor_pago || inv.total_amount, inv.paid_by || '', inv.paid_by_phone || '')} title="WhatsApp Recibo" className="text-green-600">
                            <FileText className="h-4 w-4" />
                          </Button>
                          {inv.status === 'pago' && (
                            <Button variant="ghost" size="icon" onClick={() => openEditPayDialog(inv)} title="Editar Data do Pagamento" className="text-orange-500">
                              <Calendar className="h-4 w-4" />
                            </Button>
                          )}
                          {inv.status === 'parcial' && (
                            <Button variant="ghost" size="icon" onClick={() => openPayDialog(inv)} title="Dar Baixa (Pagar Restante)" className="text-green-600">
                              <CheckCircle2 className="h-4 w-4" />
                            </Button>
                          )}
                          <Button variant="ghost" size="icon" onClick={() => handleCancelPayment(inv)} title="Cancelar Pagamento" className="text-red-500 hover:text-red-700">
                            <Ban className="h-4 w-4" />
                          </Button>
                        </>
                      ) : (
                        <>
                          <Button variant="ghost" size="icon" onClick={() => openPayDialog(inv)} title="Dar Baixa (Marcar como Pago)" className="text-green-600">
                            <CheckCircle2 className="h-4 w-4" />
                          </Button>
                          <Button variant="ghost" size="icon" onClick={() => openLateFeeDialog(inv)} title="Calcular Multa e Juros" className="text-orange-600">
                            <Percent className="h-4 w-4" />
                          </Button>
                        </>
                      )}
                      <Button variant="ghost" size="icon" title="Ver Detalhes" onClick={() => handleOpenDetails(inv)}>
                        <FileText className="h-4 w-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
                )
              })
            )}
          </TableBody>
        </Table>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen} className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Gerar Novo Faturamento</DialogTitle>
        </DialogHeader>
        <DialogContent>
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="md:col-span-2">
                <Label>Selecionar Paciente (Opcional)</Label>
                <div className="flex gap-2 mt-1">
                  <Select
                    className="flex-1"
                    onChange={(e) => {
                      const p = patients.find(px => px.id === e.target.value)
                      if (p) selectPatient(p)
                    }}
                  >
                    <option value="">-- Buscar Paciente --</option>
                    {patients.map(p => <option key={p.id} value={p.id}>{p.nome}</option>)}
                  </Select>
                </div>
              </div>

              <div className="space-y-2">
                <Label>Cliente / Razão Social</Label>
                <Input value={form.client_name} onChange={e => setForm({ ...form, client_name: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label>CPF / CNPJ</Label>
                <Input value={form.client_document} onChange={e => setForm({ ...form, client_document: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label>Data de Emissão</Label>
                <Input type="date" value={form.date_issued} onChange={e => setForm({ ...form, date_issued: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label>Vencimento</Label>
                <Input type="date" value={form.due_date} onChange={e => setForm({ ...form, due_date: e.target.value })} />
              </div>
            </div>

            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-semibold">Itens da Fatura</h3>
                <Button variant="outline" size="sm" onClick={handleAddItem} className="gap-2">
                  <Plus className="h-4 w-4" /> Adicionar Item
                </Button>
              </div>

              {form.items?.map((item, index) => (
                <div key={index} className="grid grid-cols-12 gap-2 items-end">
                  <div className="col-span-6 space-y-1">
                    <Label className="text-xs">Descrição</Label>
                    <Input value={item.description} onChange={e => handleItemChange(index, 'description', e.target.value)} placeholder="Ex: Mensalidade Janeiro" />
                  </div>
                  <div className="col-span-2 space-y-1">
                    <Label className="text-xs">Qtd</Label>
                    <Input type="number" value={item.quantity} onChange={e => handleItemChange(index, 'quantity', Number(e.target.value))} />
                  </div>
                  <div className="col-span-3 space-y-1">
                    <Label className="text-xs">Vlr Unit</Label>
                    <Input type="number" value={item.price} onChange={e => handleItemChange(index, 'price', Number(e.target.value))} />
                  </div>
                  <div className="col-span-1 pb-1">
                    <Button variant="ghost" size="icon" onClick={() => handleRemoveItem(index)}>
                      <Trash2 className="h-4 w-4 text-destructive" />
                    </Button>
                  </div>
                </div>
              ))}

              <div className="flex justify-end pt-4 border-t">
                <div className="text-right">
                  <p className="text-sm text-muted-foreground">Total da Fatura</p>
                  <p className="text-2xl font-bold text-primary">{formatCurrency(form.total_amount || 0)}</p>
                </div>
              </div>
            </div>
          </div>
        </DialogContent>
        <DialogFooter>
          <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancelar</Button>
          <Button onClick={handleGenerate} className="gap-2">
            <CheckCircle2 className="h-4 w-4" /> Gerar e Lançar Receita
          </Button>
        </DialogFooter>
      </Dialog>

      <Dialog open={payDialogOpen} onOpenChange={setPayDialogOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{invoiceToPay?.status === 'pago' ? 'Editar Data do Pagamento' : 'Confirmar Pagamento'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <p className="text-sm text-muted-foreground">Informe a data em que o pagamento foi realizado:</p>
            <div className="space-y-2">
              <Label>Data do Pagamento</Label>
              <Input 
                type="date" 
                value={payDate} 
                onChange={e => setPayDate(e.target.value)} 
              />
            </div>
            <div className="space-y-2">
              <Label>Conta Bancária / Destino</Label>
              <Select 
                value={selectedBankId} 
                onChange={e => setSelectedBankId(e.target.value)}
              >
                <option value="">-- Selecionar Banco --</option>
                {bankAccounts.map(ba => (
                  <option key={ba.id} value={ba.id}>{ba.nome} ({ba.banco})</option>
                ))}
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Responsável pelo Pagamento</Label>
              <Select
                value={paidBy.name}
                onChange={(e) => {
                  const opt = getPayerOptions(invoiceToPay!).find(o => o.name === e.target.value)
                  setPaidBy({ 
                    name: e.target.value, 
                    phone: opt?.phone || '',
                    document: (opt as any)?.document || ''
                  })
                }}
              >
                <option value="">-- Selecionar Pagador --</option>
                {invoiceToPay && getPayerOptions(invoiceToPay).map((o, idx) => (
                  <option key={idx} value={o.name}>{o.name} ({o.type})</option>
                ))}
              </Select>
              {paidBy.phone && (
                <p className="text-[10px] text-muted-foreground">WhatsApp: {paidBy.phone}</p>
              )}
            </div>

            <div className="space-y-2">
              <Label>Valor Pago (R$)</Label>
              <Input 
                type="number" 
                step="0.01"
                value={payAmount} 
                onChange={e => setPayAmount(e.target.value)} 
              />
            </div>

            <div className="p-3 bg-muted rounded-md text-sm">
               <strong>Falta Pagar:</strong> {formatCurrency((invoiceToPay?.total_amount || 0) - (invoiceToPay?.valor_pago || 0))} <br/>
               <span className="text-muted-foreground text-xs">Total da Fatura: {formatCurrency(invoiceToPay?.total_amount || 0)}</span>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPayDialogOpen(false)}>Cancelar</Button>
            <Button onClick={handleMarkPaid} className="bg-green-600 hover:bg-green-700">
              {invoiceToPay?.status === 'pago' ? 'Salvar Alteração' : 'Confirmar Recebimento'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={lateFeeDialogOpen} onOpenChange={setLateFeeDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Calcular Multa e Juros</DialogTitle>
          </DialogHeader>
          {invoiceToUpdate && lateFeePreview && (
            <div className="space-y-4 py-4">
              <div className="bg-muted/50 p-3 rounded-lg text-sm">
                <p><strong>Cliente:</strong> {invoiceToUpdate.client_name}</p>
                <p><strong>Vencimento:</strong> {formatDate(invoiceToUpdate.due_date)}</p>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Valor Inicial</Label>
                  <Input type="number" step="0.01" value={lateFeeForm.valorBase} onChange={(e) => setLateFeeForm({ ...lateFeeForm, valorBase: Number(e.target.value) })} />
                </div>
                <div className="space-y-2">
                  <Label>Atualizar até</Label>
                  <Input type="date" value={lateFeeForm.dataAtualizacao} onChange={(e) => setLateFeeForm({ ...lateFeeForm, dataAtualizacao: e.target.value })} />
                </div>
              </div>

              <div className="grid gap-2 rounded-lg border p-3 text-sm">
                <div className="flex justify-between"><span>Dias em atraso</span><strong>{lateFeePreview.diasAtraso}</strong></div>
                <div className="flex justify-between"><span>Multa 2%</span><strong>{formatCurrency(lateFeePreview.multa)}</strong></div>
                <div className="flex justify-between"><span>Juros 1% ao mês</span><strong>{formatCurrency(lateFeePreview.juros)}</strong></div>
                <div className="flex justify-between border-t pt-2 text-base"><span>Valor atualizado</span><strong className="text-primary">{formatCurrency(lateFeePreview.valorAtualizado)}</strong></div>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setLateFeeDialogOpen(false)}>Cancelar</Button>
            <Button onClick={handleApplyLateFee}>Atualizar Valor</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={batchDialogOpen} onOpenChange={setBatchDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Gerar Faturas via Contratos</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 pt-4">
            <p className="text-sm text-muted-foreground">
              Isso irá gerar uma fatura (e conta a receber) para <strong>cada contrato ativo</strong> dos pacientes.
            </p>
            <div className="space-y-2">
              <Label>Descrição do Item</Label>
              <Input 
                value={batchForm.description} 
                onChange={e => setBatchForm({...batchForm, description: e.target.value})} 
                placeholder="Ex: Mensalidade Assistencial - Maio"
              />
            </div>
            <div className="space-y-2">
              <Label>Data de Emissão</Label>
              <Input 
                type="date" 
                value={batchForm.date_issued} 
                onChange={e => setBatchForm({...batchForm, date_issued: e.target.value})} 
              />
            </div>
            <div className="space-y-2">
              <Label>Data de Vencimento</Label>
              <Input 
                type="date" 
                value={batchForm.due_date} 
                onChange={e => setBatchForm({...batchForm, due_date: e.target.value})} 
              />
            </div>
          </div>
          <DialogFooter className="mt-4">
            <Button variant="outline" onClick={() => setBatchDialogOpen(false)}>Cancelar</Button>
            <Button onClick={handleGenerateBatch} className="gap-2">
              <Layers className="h-4 w-4" /> Gerar Faturas
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={detailsOpen} onOpenChange={setDetailsOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Detalhes da Fatura</DialogTitle>
          </DialogHeader>
          {selectedInvoice && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <p className="text-muted-foreground">Cliente</p>
                  <p className="font-semibold">{selectedInvoice.client_name}</p>
                  {patients.find(p => p.id === selectedInvoice.patient_id)?.responsavel && (
                    <p className="text-xs text-muted-foreground">
                      Resp: {patients.find(p => p.id === selectedInvoice.patient_id)?.responsavel}
                    </p>
                  )}
                </div>
                <div>
                  <p className="text-muted-foreground">Documento</p>
                  <p className="font-semibold">{selectedInvoice.client_document || '—'}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">Emissão</p>
                  <p className="font-semibold">{formatDate(selectedInvoice.date_issued)}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">Vencimento</p>
                  <p className="font-semibold">{formatDate(selectedInvoice.due_date)}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">Status</p>
                  <Badge variant={selectedInvoice.status === 'pago' ? 'success' : selectedInvoice.status === 'pendente' ? 'warning' : 'destructive'}>
                    {selectedInvoice.status}
                  </Badge>
                </div>
                <div>
                  <p className="text-muted-foreground">Total</p>
                  <p className="font-bold text-lg text-primary">{formatCurrency(selectedInvoice.total_amount)}</p>
                </div>
              </div>

              <div className="pt-4 border-t">
                <h4 className="font-medium mb-3">Itens da Fatura</h4>
                <div className="space-y-2">
                  {(selectedInvoice.items || []).map((item, idx) => (
                    <div key={idx} className="flex justify-between items-center bg-muted/30 p-2 rounded text-sm">
                      <div>
                        <p className="font-medium">{item.description}</p>
                        <p className="text-muted-foreground text-xs">{item.quantity}x {formatCurrency(item.price)}</p>
                      </div>
                      <p className="font-semibold">{formatCurrency(item.quantity * item.price)}</p>
                    </div>
                  ))}
                  {(!selectedInvoice.items || selectedInvoice.items.length === 0) && (
                    <p className="text-sm text-muted-foreground">Nenhum item cadastrado.</p>
                  )}
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button onClick={() => setDetailsOpen(false)}>Fechar</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
