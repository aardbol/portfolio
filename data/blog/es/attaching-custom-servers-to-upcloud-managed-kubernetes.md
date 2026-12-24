---
title: Adjuntar servidores en la nube personalizados a UpCloud Managed Kubernetes
date: 2026-06-22
summary: UpCloud Kubernetes Service (UKS) proporciona un plano de control gestionado. Pero también puedes adjuntar servidores en la nube individuales directamente, fuera del mecanismo de node groups. Así es como funciona.
tags:
  - Kubernetes
  - UpCloud
  - cloud-init
  - Networking
  - Cilium
---

UpCloud Kubernetes Service (UKS) proporciona un plano de control gestionado. Puedes escalar la capacidad mediante node groups a través de la API de UKS. Pero también puedes adjuntar servidores en la nube individuales directamente, fuera del mecanismo de node groups.

Lo probé de principio a fin en un clúster de UKS 1.35.

## ¿Por qué molestarse?

Herramientas como Karpenter necesitan esta capacidad. Karpenter aprovisiona servidores de uno en uno y elige el plan más rentable para cada carga de trabajo. Sin la posibilidad de adjuntar máquinas virtuales arbitrarias, Karpenter no puede funcionar con UKS.

Y también porque experimentar es divertido.

## Cómo funciona

Crea una VM con `POST /server`, adjúntala a la red privada del clúster e inicia kubelet directamente con `--cloud-provider=external`. La VM se registra en el plano de control en cuanto arranca kubelet. Cilium despliega su DaemonSet en el nodo y los pods se programan en uno o dos minutos.

El requisito clave: la VM debe estar en la misma región que el clúster. Las redes privadas SDN de UpCloud UKS no abarcan regiones. Una VM en `fi-hel1` no puede unirse a una red privada en `de-fra1`.

## La prueba

Realicé dos pruebas en un clúster de UKS 1.35 con Cilium CNI y dos nodos existentes.

### Prueba 1: solo con una red pública

Creé una VM CLOUDNATIVE-1xCPU-4GB con la plantilla de UpCloud K8s 1.35, solo con interfaces pública y utility. El script de cloud-init ejecutó `kubeadm join` contra el endpoint público del servidor de API.

Esto sí registró el nodo, como mostró `kubectl get nodes`, pero se quedó en `NotReady`. El endpoint interno del servidor de API (`:6443`) no era accesible desde fuera de la red de UKS y Cilium no podía llegar al plano de control para inicializarse.

### Prueba 2: adjuntar la red privada de UKS

Creé una segunda VM con la plantilla de UpCloud K8s 1.35. Esta vez la adjunté a la red privada del clúster (`10.0.0.0/24`) usando `--network "type=private,network=<uks-network-uuid>"`.

El script de cloud-init escribió el certificado y los archivos de configuración de kubelet, y luego inició kubelet directamente con `--cloud-provider=external` y `--register-with-taints=node.cluster.x-k8s.io/uninitialized:NoSchedule` contra el endpoint interno del servidor de API (`:6443`). El endpoint interno fue accesible de inmediato a través de la red privada.

En 90 segundos el nodo alcanzó el estado `Ready`, con Cilium desplegado:

```bash
NAME               STATUS   ROLES    VERSION   AGE
custom-worker-01   Ready    <none>   v1.35.6   3m15s
```

Programé un pod de nginx y verifiqué la conectividad.

## Paso a paso

### 1. Generar un certificado de cliente de kubelet (CSR manual)

UKS no habilita la autenticación mediante bootstrap tokens, así que `kubeadm join` con un token no funcionará. En su lugar, genera un certificado de cliente de kubelet en tu máquina de administración:

```bash
NODE_NAME="custom-worker-01"
openssl genrsa -out /tmp/kubelet-client.key 2048
openssl req -new -key /tmp/kubelet-client.key \
  -subj "/CN=system:node:${NODE_NAME}/O=system:nodes" \
  | base64 -w0 > /tmp/csr.b64

CSR_B64=$(cat /tmp/csr.b64)
cat <<EOF | kubectl create -f -
apiVersion: certificates.k8s.io/v1
kind: CertificateSigningRequest
metadata:
  name: kubelet-${NODE_NAME}
spec:
  request: ${CSR_B64}
  signerName: kubernetes.io/kube-apiserver-client-kubelet
  usages:
  - digital signature
  - key encipherment
  - client auth
EOF

sleep 3
kubectl get csr kubelet-${NODE_NAME} \
  -o jsonpath='{.status.certificate}' | base64 -d > /tmp/kubelet-client.crt

# Combine cert + key into one file (UKS convention)
cat /tmp/kubelet-client.crt /tmp/kubelet-client.key > /tmp/kubelet-client.pem
```

### 2. Extraer la CA del clúster y codificar los certificados

```bash
# Extract the cluster CA
kubectl config view --minify --raw \
  -o jsonpath='{.clusters[0].cluster.certificate-authority-data}' \
  | base64 -d > /tmp/ca.crt

# Base64-encode for embedding in cloud-init
CA_B64=$(base64 -w0 < /tmp/ca.crt)
CERT_B64=$(base64 -w0 < /tmp/kubelet-client.pem)
echo "CA_B64: ${CA_B64}"
echo "CERT_B64: ${CERT_B64}"
```

### 3. Guardar el script de Cloud-Init para usarlo al crear la VM

Sustituye `<CA_B64>` y `<CERT_B64>` por los valores del paso 2. Sustituye `<INTERNAL_API_ENDPOINT>` por el nombre de host interno del servidor de API y `<NODE_NAME>` por el nombre de nodo previsto (debe coincidir con el nombre de host de la VM de UpCloud).

```yaml
#cloud-config

write_files:
  - path: /etc/kubernetes/pki/ca.crt
    encoding: base64
    content: <CA_B64>

  - path: /var/lib/kubelet/pki/kubelet-client-current.pem
    encoding: base64
    content: <CERT_B64>
    permissions: "0600"

  - path: /etc/kubernetes/kubelet.conf
    content: |
      apiVersion: v1
      kind: Config
      clusters:
      - cluster:
          certificate-authority: /etc/kubernetes/pki/ca.crt
          server: https://<INTERNAL_API_ENDPOINT>:6443
        name: default-cluster
      contexts:
      - context:
          cluster: default-cluster
          namespace: default
          user: default-auth
        name: default-context
      current-context: default-context
      users:
      - name: default-auth
        user:
          client-certificate: /var/lib/kubelet/pki/kubelet-client-current.pem
          client-key: /var/lib/kubelet/pki/kubelet-client-current.pem

  - path: /var/lib/kubelet/config.yaml
    content: |
      apiVersion: kubelet.config.k8s.io/v1beta1
      kind: KubeletConfiguration
      authentication:
        anonymous:
          enabled: false
        webhook:
          cacheTTL: 0s
          enabled: true
        x509:
          clientCAFile: /etc/kubernetes/pki/ca.crt
      authorization:
        mode: Webhook
        webhook:
          cacheAuthorizedTTL: 0s
          cacheUnauthorizedTTL: 0s
      cgroupDriver: systemd
      clusterDNS:
      - 10.96.0.10
      clusterDomain: cluster.local
      containerRuntimeEndpoint: unix:///var/run/containerd/containerd.sock
      healthzBindAddress: 127.0.0.1
      healthzPort: 10248
      imageGCHighThresholdPercent: 85
      logging:
        verbosity: 0
      resolvConf: /run/systemd/resolve/resolv.conf
      rotateCertificates: true
      staticPodPath: /etc/kubernetes/manifests

runcmd:
  - mkdir -p /etc/kubernetes/pki /var/lib/kubelet/pki /etc/kubernetes/manifests
  - systemctl daemon-reload
  - >
    kubelet \
      --kubeconfig=/etc/kubernetes/kubelet.conf \
      --config=/var/lib/kubelet/config.yaml \
      --hostname-override=<NODE_NAME> \
      --address=<VM_PRIVATE_IP> \
      --cloud-provider=external \
      --register-with-taints=node.cluster.x-k8s.io/uninitialized:NoSchedule \
      --cgroup-driver=systemd
```

### 4. Buscar el UUID de la red de UKS

```bash
upctl kubernetes show <cluster-name>
```

Busca `Network UUID` en la salida. O extráelo de un nodo existente:

```bash
kubectl get node <existing-node> -o jsonpath='{.metadata.annotations}' | grep upcloud-vm-private-nw-uuid
```

### 5. Crear la VM

```bash
upctl server create \
  --zone de-fra1 \
  --hostname custom-worker-01 \
  --title "custom-worker-01" \
  --plan "CLOUDNATIVE-1xCPU-4GB" \
  --os "01000000-0000-4000-8000-000160150100" \
  --ssh-keys ~/.ssh/id_ed25519.pub \
  --network "type=public" \
  --network "type=utility" \
  --network "type=private,network=<uks-network-uuid>" \
  --enable-metadata \
  --user-data "$(cat cloud-init.yaml)" \
  --wait
```

Tu zona debe coincidir con la zona del clúster. Usa el UUID de la plantilla K8s de UpCloud (`01000000-0000-4000-8000-000160150100`) como `--os`. El `--hostname` debe coincidir con `<NODE_NAME>` usado en la CSR y en el script de cloud-init — el UKS CCM empareja los nodos con las VM por su nombre de host.

### 6. Verificar

```bash
kubectl get nodes -o wide
```

## Notas

1. **Tu VM debe estar en la misma región que el clúster.** Las redes privadas SDN tienen alcance regional. No se pueden adjuntar VM de otra región.
2. **El puerto del servidor de API cambia según el contexto.** El endpoint interno escucha en `6443`. El balanceador de carga público usa `7443`. Las VM de la red privada deben usar `6443`.
3. **El hash de la CA en el ConfigMap `cluster-info` puede no coincidir.** Extraje el hash real del certificado del servidor de API: `openssl s_client -connect <host>:6443 </dev/null 2>/dev/null | openssl x509 -pubkey -noout | sha256sum`.
4. **Debian coloca los plugins de CNI en el lugar equivocado.** Kubelet busca en `/usr/lib/cni`. Cilium se instala en `/opt/cni/bin`. La plantilla K8s de UpCloud lo resuelve con un enlace simbólico. Si usas una plantilla Debian simple, añade `ln -sf /opt/cni/bin /usr/lib/cni` a tu cloud-init.
5. **No configures `--node-ip`.** Con `--cloud-provider=external`, el CCM gestiona las IP de los nodos. Configurar `--node-ip` manualmente interfiere con la inicialización del CCM. El flag `--address` del script controla a qué IP se enlaza kubelet (la IP privada de SDN). Confirma la numeración de tu interfaz ejecutando `ip addr` en un nodo de UKS existente — `eth3` es lo habitual, pero varía.
6. **Los bootstrap tokens no funcionarán.** UKS no habilita `--enable-bootstrap-token-auth` en el servidor de API, y kubeadm v1.35 tiene un bug de bucle de reintentos de JWS. Usa en su lugar el enfoque de certificado basado en CSR descrito arriba, en vez de `kubeadm join`.
