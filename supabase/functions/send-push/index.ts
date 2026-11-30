// @ts-nocheck
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const vapidPublicKey = Deno.env.get('VAPID_PUBLIC_KEY')!;
const vapidPrivateKey = Deno.env.get('VAPID_PRIVATE_KEY')!;
const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

webpush.setVapidDetails(
  'mailto:support@flowspaceapp.netlify.app',
  vapidPublicKey,
  vapidPrivateKey
);

async function sendPushToEmail(
  supabase: ReturnType<typeof createClient>,
  targetEmail: string,
  payload: { title: string; body: string; url: string; tag: string }
) {
  const cleanEmail = targetEmail.trim().toLowerCase();
  if (!cleanEmail) return 0;

  const { data: subscriptions, error } = await supabase
    .from('push_subscriptions')
    .select('*')
    .ilike('user_email', cleanEmail);

  if (error || !subscriptions?.length) {
    console.log('No active push subscriptions for:', cleanEmail);
    return 0;
  }

  const notificationPayload = JSON.stringify(payload);

  const results = await Promise.allSettled(
    subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          notificationPayload
        );
      } catch (err: any) {
        if (err.statusCode === 410 || err.statusCode === 404) {
          await supabase.from('push_subscriptions').delete().eq('id', sub.id);
        }
        throw err;
      }
    })
  );

  return results.filter((r) => r.status === 'fulfilled').length;
}

serve(async (req) => {
  try {
    const payload = await req.json();
    const { type, record, old_record } = payload;

    if (!record) {
      return new Response(JSON.stringify({ message: 'No record payload' }), {
        status: 200,
      });
    }

    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    let recipientEmail = '';
    let title = '';
    let body = '';
    const orderLabel = record.employee_order_code || record.title || 'Order';
    const newStatus = String(record.status || '').trim().toLowerCase();
    const oldStatus = String(old_record?.status || '').trim().toLowerCase();

    const getEmployee = async (empId: string | null) => {
      if (!empId) return null;
      const { data } = await supabase
        .from('employees')
        .select('email, name')
        .eq('id', empId)
        .single();
      return data;
    };

    const getOwner = async (ownerId: string | null) => {
      if (!ownerId) return null;
      const { data } = await supabase
        .from('profiles')
        .select('email, company_name')
        .eq('id', ownerId)
        .single();
      return data;
    };

    // 1. NEW ORDER CREATED & ASSIGNED (Company -> Employee)
    if (type === 'INSERT') {
      if (!record.assigned_to) {
        return new Response(JSON.stringify({ message: 'Self-assigned order, skipped' }), {
          status: 200,
        });
      }

      const employee = await getEmployee(record.assigned_to);
      if (employee?.email) {
        recipientEmail = employee.email;
        title = `🆕 New Order Assigned: ${orderLabel}`;
        body = `${record.title || 'New task'}${record.client_name ? ` · Client: ${record.client_name}` : ''} · Fee: Rs. ${record.employee_fee || 0}`;
      }
    }
    // 2. EXISTING ORDER UPDATED
    else if (type === 'UPDATE') {
      const assigneeChanged = old_record?.assigned_to !== record.assigned_to;
      const paymentChanged = old_record?.payment_status !== record.payment_status;
      const clientPayChanged = old_record?.client_payment_status !== record.client_payment_status;

      // Case A: Assigned or Re-assigned to an Employee (Company -> Employee)
      if (record.assigned_to && assigneeChanged) {
        const employee = await getEmployee(record.assigned_to);
        if (employee?.email) {
          recipientEmail = employee.email;
          title = `🆕 New Order Assigned: ${orderLabel}`;
          body = `${record.title || 'New task'}${record.client_name ? ` · Client: ${record.client_name}` : ''} · Fee: Rs. ${record.employee_fee || 0}`;
        }
      }
      // Case B: Staff Payout Marked as Paid (Company -> Employee)
      else if (
        record.assigned_to &&
        paymentChanged &&
        String(record.payment_status || '').toLowerCase() === 'paid'
      ) {
        const employee = await getEmployee(record.assigned_to);
        if (employee?.email) {
          recipientEmail = employee.email;
          title = `💰 Payment Sent: ${orderLabel}`;
          body = `Rs. ${record.employee_fee || 0} has been marked as Paid!`;
        }
      }
      // Case C: Update / Revision Requested by Company (Company -> Employee)
      else if (
        record.assigned_to &&
        (newStatus === 'revision' ||
          (record.revision_note && old_record?.revision_note !== record.revision_note)) &&
        !assigneeChanged &&
        !paymentChanged &&
        !clientPayChanged
      ) {
        const employee = await getEmployee(record.assigned_to);
        if (employee?.email) {
          recipientEmail = employee.email;
          title = `⚠️ Update Requested: ${orderLabel}`;
          body = record.revision_note || 'Please check and update this order.';
        }
      }
      // Case D: Status Updated by Employee (Employee -> Company Owner)
      else if (
        record.assigned_to &&
        oldStatus !== newStatus &&
        ['in_progress', 'review', 'done'].includes(newStatus)
      ) {
        const [owner, employee] = await Promise.all([
          getOwner(record.user_id),
          getEmployee(record.assigned_to),
        ]);
        if (owner?.email) {
          const statusLabels: Record<string, string> = {
            in_progress: 'In Progress',
            review: 'In Review',
            done: 'Completed',
          };
          recipientEmail = owner.email;
          title = `🔔 Order ${statusLabels[newStatus] || newStatus}: ${orderLabel}`;
          body = `${employee?.name || 'Employee'} updated "${record.title}" to ${statusLabels[newStatus] || newStatus}.`;
        }
      }
    }

    if (!recipientEmail || !title) {
      console.log('Skipped update:', { type, newStatus, oldStatus, revision_note: record.revision_note });
      return new Response(JSON.stringify({ message: 'No relevant notification trigger' }), {
        status: 200,
      });
    }

    const sentCount = await sendPushToEmail(supabase, recipientEmail, {
      title,
      body,
      url: '/',
      tag: `order-${record.id}-${Date.now()}`,
    });

    console.log('Push result:', { to: recipientEmail, title, sentCount });

    return new Response(JSON.stringify({ sent: sentCount, to: recipientEmail }), {
      status: 200,
    });
  } catch (err: any) {
    console.error('send-push error:', err);
    return new Response(JSON.stringify({ error: err.message }), { status: 500 });
  }
});